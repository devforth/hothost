#!/usr/bin/env bash

# $1: os-release file, $2: key. The file is only read as text, never run.
# LC_ALL=C: without it sed in Alpine stops at bytes that are not UTF-8.
read_os_release_value() {
  sed -n "s/^$2=//p" "$1" 2>/dev/null | tail -n 1 |
    LC_ALL=C sed -e 's/[[:space:]]*$//' -e "s/^\([\"']\)\(.*\)\1\$/\2/" -e 's/\\\(.\)/\1/g'
}

# $1: HOST_OS or CONTAINER_OS, $2: os-release file, $3: lsb-release file
set_os_from_file() {
  local prefix="$1"
  local file="$2"
  local lsb_file="$3"
  local key
  local value

  for key in NAME ID ID_LIKE VERSION VERSION_ID; do
    value="$(read_os_release_value "$file" "$key")"
    if [ "$key" = "VERSION" ] && [ -f "$file" ]; then
      value="${value:-$(read_os_release_value "$file" VERSION_ID)}"
      value="${value:-$(read_os_release_value "$lsb_file" DISTRIB_RELEASE)}"
    fi
    printf -v "${prefix}_${key}" '%s' "${value:-unknown}"
  done

  if [ -f "$file" ] && [ -s "$file" ]; then
    printf -v "${prefix}_DETECTION" '%s' "$file"
  else
    printf -v "${prefix}_DETECTION" '%s' "unknown"
  fi
}

# $1: root folder, empty on a real system
detect_container() {
  local root="$1"
  local first_process_kind

  SYSTEM_CONTAINER="$(systemd-detect-virt --container 2>/dev/null)"
  SYSTEM_CONTAINER_DETECTION="systemd-detect-virt"
  if [ -n "$SYSTEM_CONTAINER" ] && [ "$SYSTEM_CONTAINER" != "none" ]; then
    return
  fi

  first_process_kind="$(cat "$root/proc/1/environ" 2>/dev/null | tr '\000' '\n' | sed -n 's/^container=//p')"
  if [ -e "$root/.dockerenv" ]; then
    SYSTEM_CONTAINER="docker"
    SYSTEM_CONTAINER_DETECTION="/.dockerenv"
  elif [ -e "$root/run/.containerenv" ]; then
    SYSTEM_CONTAINER="podman"
    SYSTEM_CONTAINER_DETECTION="/run/.containerenv"
  elif [ -n "$KUBERNETES_SERVICE_HOST" ]; then
    SYSTEM_CONTAINER="kubernetes"
    SYSTEM_CONTAINER_DETECTION="KUBERNETES_SERVICE_HOST"
  elif [ -n "$first_process_kind" ]; then
    SYSTEM_CONTAINER="$first_process_kind"
    SYSTEM_CONTAINER_DETECTION="/proc/1/environ"
  elif [ -e "$root/host/etc/os-release" ]; then
    SYSTEM_CONTAINER="unknown"
    SYSTEM_CONTAINER_DETECTION="/host/etc/os-release"
  elif grep -qsi microsoft "$root/proc/sys/kernel/osrelease"; then
    SYSTEM_CONTAINER="wsl"
    SYSTEM_CONTAINER_DETECTION="/proc/sys/kernel/osrelease"
  else
    SYSTEM_CONTAINER="none"
    SYSTEM_CONTAINER_DETECTION="none"
  fi
}

# For the user, LXC, WSL and OpenVZ are ordinary servers, unless the file of the host is mounted
runs_directly_on_host() {
  local root="$1"
  case "$SYSTEM_CONTAINER" in
    none) return 0 ;;
    lxc | lxc-libvirt | wsl | openvz) [ ! -e "$root/host/etc/os-release" ] ;;
    *) return 1 ;;
  esac
}

# $1: root folder, empty on a real system. Needs SYSTEM_CONTAINER.
detect_os() {
  local root="$1"
  local own_file="$root/etc/os-release"
  local key

  if [ ! -e "$own_file" ]; then
    own_file="$root/usr/lib/os-release"
  fi

  if runs_directly_on_host "$root"; then
    set_os_from_file HOST_OS "$own_file" "$root/etc/lsb-release"
    for key in NAME ID ID_LIKE VERSION VERSION_ID DETECTION; do
      printf -v "CONTAINER_OS_$key" '%s' "none"
    done
  else
    set_os_from_file HOST_OS "$root/host/etc/os-release" "$root/host/etc/lsb-release"
    set_os_from_file CONTAINER_OS "$own_file" "$root/etc/lsb-release"
  fi
}

detect_kernel() {
  SYSTEM_KERNEL_NAME="$(uname -s 2>/dev/null)"
  SYSTEM_KERNEL_VERSION="$(uname -r 2>/dev/null || cat /proc/sys/kernel/osrelease 2>/dev/null)"
  SYSTEM_ARCHITECTURE="$(uname -m 2>/dev/null)"

  SYSTEM_KERNEL_NAME="${SYSTEM_KERNEL_NAME:-unknown}"
  SYSTEM_KERNEL_VERSION="${SYSTEM_KERNEL_VERSION:-unknown}"
  SYSTEM_ARCHITECTURE="${SYSTEM_ARCHITECTURE:-unknown}"
}

# $1: cpuinfo file, $2: key
read_cpuinfo_value() {
  sed -n "s/^$2[[:space:]]*:[[:space:]]*//p" "$1" 2>/dev/null | head -n 1
}

# $1: key. lscpu prints "-" when it does not know the value.
read_lscpu_value() {
  LC_ALL=C lscpu 2>/dev/null | sed -n "s/^[[:space:]]*$1:[[:space:]]*//p" | head -n 1 | sed 's/^-$//'
}

# $1: cpuinfo file, $2: cpufreq folder. Prints Hz; the files in the folder have kHz, cpuinfo has MHz.
read_cpu_freq() {
  local khz
  khz="$(cat "$2/base_frequency" 2>/dev/null || cat "$2/cpuinfo_max_freq" 2>/dev/null)"
  if [ -n "$khz" ]; then
    echo "${khz}000"
  else
    read_cpuinfo_value "$1" "cpu MHz" | LC_ALL=C awk '{ printf "%.0f", $1 * 1000000 }'
  fi
}

# $1: cpuinfo file, $2: cpufreq folder
detect_cpu() {
  local lscpu_model

  SYSTEM_CPU_LOGICAL_CPU_COUNT="$(grep -c '^processor[[:space:]]*:' "$1" 2>/dev/null)"
  SYSTEM_CPU_VENDOR="$(read_cpuinfo_value "$1" vendor_id)"
  SYSTEM_CPU_MODEL="$(read_cpuinfo_value "$1" "model name")"
  SYSTEM_CPU_FREQ="$(read_cpu_freq "$1" "$2")"
  SYSTEM_CPU_DETECTION="/proc/cpuinfo"

  # On ARM cpuinfo has only number codes or a general name like "ARMv7 Processor rev 3 (v7l)"
  if [ -z "$SYSTEM_CPU_MODEL" ] || [[ "$SYSTEM_CPU_MODEL" = ARMv* ]]; then
    lscpu_model="$(read_lscpu_value "Model name")"
    if [ -n "$lscpu_model" ]; then
      SYSTEM_CPU_MODEL="$lscpu_model"
      SYSTEM_CPU_DETECTION="lscpu"
    fi
  fi
  if [ -z "$SYSTEM_CPU_VENDOR" ]; then
    SYSTEM_CPU_VENDOR="$(read_lscpu_value "Vendor ID")"
  fi
  if [ "${SYSTEM_CPU_LOGICAL_CPU_COUNT:-0}" = "0" ]; then
    SYSTEM_CPU_LOGICAL_CPU_COUNT="$(read_lscpu_value "CPU(s)")"
  fi

  if [ -z "$SYSTEM_CPU_MODEL" ]; then
    SYSTEM_CPU_DETECTION="unknown"
  fi
  SYSTEM_CPU_LOGICAL_CPU_COUNT="${SYSTEM_CPU_LOGICAL_CPU_COUNT:-unknown}"
  SYSTEM_CPU_VENDOR="${SYSTEM_CPU_VENDOR:-unknown}"
  SYSTEM_CPU_MODEL="${SYSTEM_CPU_MODEL:-unknown}"
  SYSTEM_CPU_FREQ="${SYSTEM_CPU_FREQ:-unknown}"
}

# $1: meminfo file, $2: key. The file has kB, the result is in bytes.
# printf: old versions of awk print big numbers like 4.03659e+10.
read_meminfo_bytes() {
  local bytes
  bytes="$(awk -v key="$2:" '$1 == key { printf "%.0f", $2 * 1024 }' "$1" 2>/dev/null)"
  echo "${bytes:-unknown}"
}

# $1: meminfo file
detect_memory() {
  SYSTEM_TOTAL_RAM="$(read_meminfo_bytes "$1" MemTotal)"
  SYSTEM_FREE_RAM="$(read_meminfo_bytes "$1" MemAvailable)"
  SYSTEM_TOTAL_SWAP="$(read_meminfo_bytes "$1" SwapTotal)"
  SYSTEM_FREE_SWAP="$(read_meminfo_bytes "$1" SwapFree)"
  if [ "$SYSTEM_TOTAL_RAM" = "unknown" ]; then
    SYSTEM_RAM_DETECTION="unknown"
  else
    SYSTEM_RAM_DETECTION="/proc/meminfo"
  fi
}

# $1: cpuinfo file
detect_virtualization() {
  SYSTEM_VIRTUALIZATION="$(systemd-detect-virt --vm 2>/dev/null)"
  SYSTEM_VIRT_DETECTION="systemd-detect-virt"
  if [ "$SYSTEM_VIRTUALIZATION" = "vm-other" ]; then
    SYSTEM_VIRTUALIZATION="hypervisor"
  fi

  if [ -z "$SYSTEM_VIRTUALIZATION" ]; then
    SYSTEM_VIRTUALIZATION="$(read_lscpu_value "Hypervisor vendor" | tr '[:upper:]' '[:lower:]')"
    SYSTEM_VIRT_DETECTION="lscpu"
  fi
  if [ -z "$SYSTEM_VIRTUALIZATION" ]; then
    SYSTEM_VIRT_DETECTION="/proc/cpuinfo"
    if grep -qsE '^flags.* hypervisor( |$)' "$1"; then
      SYSTEM_VIRTUALIZATION="hypervisor"
    elif grep -qs '^flags' "$1"; then
      SYSTEM_VIRTUALIZATION="none"
    else
      # ARM has no such flag
      SYSTEM_VIRTUALIZATION="unknown"
      SYSTEM_VIRT_DETECTION="unknown"
    fi
  fi
}

# $1: root folder, empty on a real system. k3s and MicroK8s (kubelite) have kubelet inside their own process.
detect_kubernetes() {
  if [ -n "$KUBERNETES_SERVICE_HOST" ] ||
    grep -qsxE 'kubelet|kubelite|k3s.*' "$1"/proc/[0-9]*/comm "$1"/host/proc/[0-9]*/comm; then
    HOST_IS_K8S_NODE="true"
  else
    HOST_IS_K8S_NODE="false"
  fi
}

escape_json() {
  printf '%s' "$1" | LC_ALL=C sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\000-\037'
}

# Set only by the tests: they load the functions without starting the agent
if [ -n "$HOTHOST_TEST_LOAD_ONLY" ]; then
  return 0 2>/dev/null
fi

CLOUDFLARE_RESPONSE=$( curl -s https://www.cloudflare.com/cdn-cgi/trace )
HOST_PUBLIC_IP_COUNTRY=`echo "$CLOUDFLARE_RESPONSE" | grep loc | cut -f 2 -d '='`
HOST_PUBLIC_IP=`echo "$CLOUDFLARE_RESPONSE" | grep ip | cut -f 2 -d '='`

HOST_PUBLIC_IP_FALLBACK=`curl -s ifconfig.me`

if [ -f "/host/etc/hostname" ]; then
  HOSTNAME=`cat /host/etc/hostname`
else
  HOSTNAME=`cat /etc/hostname`
fi

detect_container ""
detect_os ""
detect_kernel
detect_cpu /proc/cpuinfo /sys/devices/system/cpu/cpu0/cpufreq
detect_virtualization /proc/cpuinfo
detect_kubernetes ""

# Every text value of JSON_DATA: all variables whose names start like this
for name in HOSTNAME ${!HOST_PUBLIC_IP@} ${!HOST_OS_@} ${!CONTAINER_@} ${!SYSTEM_@}; do
  printf -v "$name" '%s' "$(escape_json "${!name}")"
done

if [ -z "$HOTHOST_MONITOR_INTERVAL" ]
then
  echo "You did not set HOTHOST_MONITOR_INTERVAL, pulling every 60 seconds"
  HOTHOST_MONITOR_INTERVAL=60
fi

if [ -z "$HOTHOST_AGENT_SECRET" ]
then
  echo "You have to set HOTHOST_AGENT_SECRET to deliver data to hothost server https://github.com/devforth/hothost"
  exit -1
fi

if [ -z "$HOTHOST_SERVER_BASE" ]
then
  echo "You have to set HOTHOST_SERVER_BASE to deliver data to hothost server https://github.com/devforth/hothost"
  exit -1
fi

IS_RESTART=1
if [ -f /pscommand ]; then
  pscommand='/pscommand'
else
  pscommand='ps'
fi

log_agent_message() {
  local label="$1"
  local message="$2"
  if command -v ts > /dev/null 2>&1; then
    printf '%s\n' "$message" | ts | while IFS= read -r line; do
      echo "${line} ℹ️ ${label}"
    done
  else
    echo "${message} ℹ️ ${label}"
  fi
}

extract_response_header() {
  local header_name="$1"
  local headers_file="$2"
  grep -i "^${header_name}:" "$headers_file" | tail -n 1 | cut -d ':' -f 2- | sed -e 's/\r$//' -e 's/^[[:space:]]*//'
}

print_selected_response_headers() {
  local label="$1"
  local headers_file="$2"
  local status_line
  local header_name
  local header_value
  local -a debug_headers=(
    "server"
    "content-type"
    "cf-ray"
    "cf-cache-status"
    "cf-mitigated"
    "x-request-id"
    "x-correlation-id"
    "x-amz-cf-id"
    "x-amz-cf-pop"
    "retry-after"
    "location"
    "via"
    "x-cache"
  )

  status_line="$(grep '^HTTP/' "$headers_file" | tail -n 1 | sed 's/\r$//')"
  if [ -n "$status_line" ]; then
    log_agent_message "$label" "Response status line: $status_line"
  fi

  for header_name in "${debug_headers[@]}"; do
    header_value="$(extract_response_header "$header_name" "$headers_file")"
    if [ -n "$header_value" ]; then
      log_agent_message "$label" "Response header ${header_name}: ${header_value}"
    fi
  done
}

post_json_with_retry() {
  local label="$1"
  local url="$2"
  local payload="$3"
  local curl_exit
  local delay
  local header_file
  local http_code
  local stderr_file
  local attempt=1
  local -a retry_delays=(1 2 3 5 8)
  local total_attempts=$(( ${#retry_delays[@]} + 1 ))
  local user_agent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/100.0.4896.127 Safari/537.36'

  while [ "$attempt" -le "$total_attempts" ]; do
    header_file="$(mktemp)"
    stderr_file="$(mktemp)"

    http_code="$(
      curl -sS \
       -D "$header_file" \
       -o /dev/null \
       -w '%{http_code}' \
       -X POST "$url" \
       -H 'Content-Type: application/json' \
       -d "$payload" \
       -A "$user_agent" \
        2>"$stderr_file"
    )"
    curl_exit=$?

    if [ "$curl_exit" -eq 0 ] && [ "$http_code" = "200" ]; then
      rm -f "$header_file" "$stderr_file"
      return 0
    fi

    if [ "$curl_exit" -ne 0 ]; then
      log_agent_message "$label" "curl failed with exit code ${curl_exit} (HTTP status ${http_code}) on attempt ${attempt}/${total_attempts}"
      if [ -s "$header_file" ]; then
        print_selected_response_headers "$label" "$header_file"
      fi
      if [ -s "$stderr_file" ]; then
        while IFS= read -r line || [ -n "$line" ]; do
          log_agent_message "$label" "curl: $line"
        done < "$stderr_file"
      fi
    else
      log_agent_message "$label" "Received HTTP status ${http_code} on attempt ${attempt}/${total_attempts}"
      print_selected_response_headers "$label" "$header_file"
    fi

    rm -f "$header_file" "$stderr_file"

    if [ "$attempt" -lt "$total_attempts" ]; then
      delay="${retry_delays[$((attempt - 1))]}"
      log_agent_message "$label" "Retrying in ${delay}s"
      sleep "$delay"
    fi

    attempt=$((attempt + 1))
  done

  log_agent_message "$label" "Exhausted retries after ${total_attempts} attempts"
  return 1
}

while :
do

  DISK_USED=`df / | tail -n 1 | tr -s " " " " | cut -d" " -f3`
  DISK_AVAILABLE=`df / | tail -n 1 | tr -s " " " " | cut -d" " -f4`

  DISK_USED=$((DISK_USED * 1024))
  DISK_AVAILABLE=$((DISK_AVAILABLE * 1024))

  detect_memory /proc/meminfo

  SYSTEM_TOTAL_PROCESSES=`$pscommand -eo pid | wc -l`

  # Detect process RSS information  
  # if free ram is less then 80% of total ram, send 10 processes, otherwise send 100 processes
  if [ "$SYSTEM_FREE_RAM" -lt $((SYSTEM_TOTAL_RAM * 80 / 100)) ] 2>/dev/null; then
    process_output=`$pscommand -eo rss,command --sort -rss | head -n 11 | sed '1d'`
  else
    # more debug might be needed 
    process_output=`$pscommand -eo rss,command --sort -rss | head -n 101 | sed '1d'`
  fi 
  JSON_PROCESS=""

  i=0
  while IFS= read -r line; do
      i=$(($i+1))
      RAM=$(echo $line | awk '{print $1;}')
      process=$(echo $line | sed "s/^[^ ]* //")

      # command lines can contain backslashes, double quotes or control
      # characters (e.g. `-c foo="bar"`) which are not valid inside a JSON
      # string as-is and would break the payload's structure server-side.
      # Escape backslashes first, then quotes, then strip control chars.
      process=$(printf '%s' "$process" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\000-\037')

      JSON_PROCESS+="\"$RAM\":\"$process\","

  done <<< "$process_output"
  JSON_PROCESS=${JSON_PROCESS::-1}
  # -------------------------------------------------------------------------------------------------

  PROC="{$JSON_PROCESS}"
  PROC_DATA="{
    \"IS_RESTART\":\"${IS_RESTART}\",
    \"SYSTEM_FREE_RAM\":\"${SYSTEM_FREE_RAM}\",
    \"SYSTEM_TOTAL_RAM\":\"${SYSTEM_TOTAL_RAM}\",
    \"SYSTEM_TOTAL_PROCESSES\":\"${SYSTEM_TOTAL_PROCESSES}\",
    \"PROCESS\":"{$JSON_PROCESS}"
  }"
  JSON_DATA="{
    \"CONTAINER_OS_NAME\":\"${CONTAINER_OS_NAME}\",
    \"CONTAINER_OS_ID\":\"${CONTAINER_OS_ID}\",
    \"CONTAINER_OS_ID_LIKE\":\"${CONTAINER_OS_ID_LIKE}\",
    \"CONTAINER_OS_VERSION\":\"${CONTAINER_OS_VERSION}\",
    \"CONTAINER_OS_VERSION_ID\":\"${CONTAINER_OS_VERSION_ID}\",
    \"CONTAINER_OS_DETECTION\":\"${CONTAINER_OS_DETECTION}\",
    \"CONTAINER_IS_OFFICIAL_IMAGE\":\"false\",
    \"HOST_NAME\":\"${HOSTNAME}\",
    \"HOST_OS_NAME\":\"${HOST_OS_NAME}\",
    \"HOST_OS_ID\":\"${HOST_OS_ID}\",
    \"HOST_OS_ID_LIKE\":\"${HOST_OS_ID_LIKE}\",
    \"HOST_OS_VERSION\":\"${HOST_OS_VERSION}\",
    \"HOST_OS_VERSION_ID\":\"${HOST_OS_VERSION_ID}\",
    \"HOST_OS_DETECTION\":\"${HOST_OS_DETECTION}\",
    \"HOST_IS_K8S_NODE\":\"${HOST_IS_K8S_NODE}\",
    \"SYSTEM_KERNEL_NAME\":\"${SYSTEM_KERNEL_NAME}\",
    \"SYSTEM_KERNEL_VERSION\":\"${SYSTEM_KERNEL_VERSION}\",
    \"SYSTEM_ARCHITECTURE\":\"${SYSTEM_ARCHITECTURE}\",
    \"SYSTEM_VIRTUALIZATION\":\"${SYSTEM_VIRTUALIZATION}\",
    \"SYSTEM_VIRT_DETECTION\":\"${SYSTEM_VIRT_DETECTION}\",
    \"SYSTEM_CONTAINER\":\"${SYSTEM_CONTAINER}\",
    \"SYSTEM_CONTAINER_DETECTION\":\"${SYSTEM_CONTAINER_DETECTION}\",
    \"SYSTEM_CPU_LOGICAL_CPU_COUNT\":\"${SYSTEM_CPU_LOGICAL_CPU_COUNT}\",
    \"SYSTEM_CPU_VENDOR\":\"${SYSTEM_CPU_VENDOR}\",
    \"SYSTEM_CPU_MODEL\":\"${SYSTEM_CPU_MODEL}\",
    \"SYSTEM_CPU_FREQ\":\"${SYSTEM_CPU_FREQ}\",
    \"SYSTEM_CPU_DETECTION\":\"${SYSTEM_CPU_DETECTION}\",
    \"SYSTEM_TOTAL_RAM\":\"${SYSTEM_TOTAL_RAM}\",
    \"SYSTEM_FREE_RAM\":\"${SYSTEM_FREE_RAM}\",
    \"SYSTEM_TOTAL_SWAP\":\"${SYSTEM_TOTAL_SWAP}\",
    \"SYSTEM_FREE_SWAP\":\"${SYSTEM_FREE_SWAP}\",
    \"SYSTEM_RAM_DETECTION\":\"${SYSTEM_RAM_DETECTION}\",
    \"SYSTEM_TOTAL_DISK_SIZE\":\"\",
    \"SYSTEM_DISK_DETECTION\":\"\",
    \"INSTANCE_CLOUD_TYPE\":\"unknown\",
    \"INSTANCE_CLOUD_INSTANCE_TYPE\":\"unknown\",
    \"INSTANCE_CLOUD_INSTANCE_REGION\":\"unknown\",
    \"DISK_USED\":\"${DISK_USED}\",
    \"DISK_AVAIL\":\"${DISK_AVAILABLE}\",
    \"HOST_PUBLIC_IP\":\"${HOST_PUBLIC_IP}\",
    \"HOST_PUBLIC_IP_FALLBACK\":\"${HOST_PUBLIC_IP_FALLBACK}\",
    \"HOST_PUBLIC_IP_COUNTRY\":\"${HOST_PUBLIC_IP_COUNTRY}\",
    \"MONITOR_INTERVAL\":\"${HOTHOST_MONITOR_INTERVAL}\"
  }"
  
  post_json_with_retry "HostInfo" "$HOTHOST_SERVER_BASE/api/data/$HOTHOST_AGENT_SECRET" "$JSON_DATA" || true
  post_json_with_retry "ProcessInfo" "$HOTHOST_SERVER_BASE/api/process/$HOTHOST_AGENT_SECRET" "$PROC_DATA" || true
 
  IS_RESTART=0
  sleep $HOTHOST_MONITOR_INTERVAL
done

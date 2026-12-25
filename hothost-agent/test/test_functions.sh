#!/usr/bin/env bash
# Tests of the functions with saved files. Start: bash test/test_functions.sh

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXAMPLES="$TEST_DIR/examples"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FAILED=0

unset KUBERNETES_SERVICE_HOST
HOTHOST_TEST_LOAD_ONLY=1
. "$TEST_DIR/../getinfo.sh"

# $1: name of the check, $2: expected, $3: received
check() {
  if [ "$2" = "$3" ]; then
    echo "ok    $1"
  else
    echo "FAIL  $1: expected [$2], received [$3]"
    FAILED=1
  fi
}

# Tools of this computer must not change the results. By default they are "missing".
systemd-detect-virt() { return 127; }
lscpu() { return 127; }

# --- os-release ---

check_os_release() {
  set_os_from_file HOST_OS "$EXAMPLES/$1/os-release"
  check "$1 os-release" "$2" \
    "$HOST_OS_NAME|$HOST_OS_ID|$HOST_OS_ID_LIKE|$HOST_OS_VERSION|$HOST_OS_VERSION_ID"
}
check_os_release ubuntu-26.04-intel "Ubuntu|ubuntu|debian|26.04.1 LTS (Resolute Raccoon)|26.04"
check_os_release ubuntu-24.04 "Ubuntu|ubuntu|debian|24.04.5 LTS (Noble Numbat)|24.04"
check_os_release debian "Debian GNU/Linux|debian|unknown|13 (trixie)|13"
check_os_release fedora "Fedora Linux|fedora|unknown|45 (Container Image)|45"
check_os_release alpine "Alpine Linux|alpine|unknown|3.25.1|3.25.1"

printf 'NAME="Debian GNU/Linux"\nID=debian\n' > "$TMP/debian-testing"
set_os_from_file HOST_OS "$TMP/debian-testing"
check "no VERSION and no VERSION_ID" "Debian GNU/Linux|unknown|unknown" \
  "$HOST_OS_NAME|$HOST_OS_VERSION|$HOST_OS_VERSION_ID"

mkdir "$TMP/lsb"
cp "$TMP/debian-testing" "$TMP/lsb/os-release"
printf 'DISTRIB_ID=Other\nDISTRIB_RELEASE="22.1"\n' > "$TMP/lsb/lsb-release"
set_os_from_file HOST_OS "$TMP/lsb/os-release" "$TMP/lsb/lsb-release"
check "version from lsb-release" "Debian GNU/Linux|debian|22.1|unknown" \
  "$HOST_OS_NAME|$HOST_OS_ID|$HOST_OS_VERSION|$HOST_OS_VERSION_ID"
echo "VERSION_ID=9" >> "$TMP/lsb/os-release"
set_os_from_file HOST_OS "$TMP/lsb/os-release" "$TMP/lsb/lsb-release"
check "VERSION_ID is before lsb-release" "9" "$HOST_OS_VERSION"
rm "$TMP/lsb/os-release"
set_os_from_file HOST_OS "$TMP/lsb/os-release" "$TMP/lsb/lsb-release"
check "lsb-release without os-release" "unknown|unknown" "$HOST_OS_NAME|$HOST_OS_VERSION"

: > "$TMP/empty"
for file in "$TMP/empty" "$TMP/missing" "$TMP"; do
  set_os_from_file HOST_OS "$file"
  check "bad os-release: ${file#"$TMP"}" "unknown|unknown|unknown" \
    "$HOST_OS_NAME|$HOST_OS_VERSION|$HOST_OS_DETECTION"
done

cat > "$TMP/quotes" <<'END'
# NAME="comment"
NAME="My \"best\" \\ OS \$HOME"
ID='single'
VERSION="$(touch BAD_FILE)"
END
set_os_from_file HOST_OS "$TMP/quotes"
check "quotes and backslash" 'My "best" \ OS $HOME' "$HOST_OS_NAME"
check "single quotes" "single" "$HOST_OS_ID"
check "content is not run" '$(touch BAD_FILE)' "$HOST_OS_VERSION"

printf 'NAME="Caf\351 \\"A\\" x"\n' > "$TMP/not-utf8"
name="$(read_os_release_value "$TMP/not-utf8" NAME)"
check "bytes not in UTF-8" $'Caf\351 "A" x' "$name"
check "bytes not in UTF-8 in JSON" $'Caf\351 \\"A\\" x' "$(escape_json "$name")"

# --- host and container ---

# Makes a root folder. $1: yes if the file of the host is mounted. Its system is Ubuntu, /etc/os-release is Alpine.
new_root() {
  ROOT="$TMP/root"
  rm -rf "$ROOT"
  mkdir -p "$ROOT/etc" "$ROOT/run" "$ROOT/proc/1"
  cp "$EXAMPLES/alpine/os-release" "$ROOT/etc/os-release"
  if [ "$1" = "yes" ]; then
    mkdir -p "$ROOT/host/etc"
    cp "$EXAMPLES/ubuntu-24.04/os-release" "$ROOT/host/etc/os-release"
  fi
}

# $1: name, $2: expected container, host system and container system
check_systems() {
  detect_container "$ROOT"
  detect_os "$ROOT"
  check "$1" "$2" "$SYSTEM_CONTAINER|$HOST_OS_NAME|$CONTAINER_OS_NAME"
}

new_root no
check_systems "directly on a host" "none|Alpine Linux|none"
check "directly on a host: all container values" "none|none|none|none|none" \
  "$CONTAINER_OS_ID|$CONTAINER_OS_ID_LIKE|$CONTAINER_OS_VERSION|$CONTAINER_OS_VERSION_ID|$CONTAINER_OS_DETECTION"

# Makes the own system Fedora in /usr/lib/os-release, next to Alpine in /etc/os-release
add_usr_lib() {
  mkdir -p "$ROOT/usr/lib"
  cp "$EXAMPLES/fedora/os-release" "$ROOT/usr/lib/os-release"
}
new_root no
add_usr_lib
check_systems "both files: /etc/os-release is first" "none|Alpine Linux|none"
check "both files: source" "$ROOT/etc/os-release" "$HOST_OS_DETECTION"
rm "$ROOT/etc/os-release"
check_systems "only /usr/lib/os-release" "none|Fedora Linux|none"
check "only /usr/lib/os-release: source" "$ROOT/usr/lib/os-release" "$HOST_OS_DETECTION"

printf 'NAME=Rolling\n' > "$ROOT/usr/lib/os-release"
echo 'DISTRIB_RELEASE=wrong' > "$ROOT/usr/lib/lsb-release"
echo 'DISTRIB_RELEASE=22.1' > "$ROOT/etc/lsb-release"
check_systems "/usr/lib/os-release without a version" "none|Rolling|none"
check "lsb-release is read from /etc" "22.1" "$HOST_OS_VERSION"

new_root no
add_usr_lib
rm "$ROOT/etc/os-release"
: > "$ROOT/.dockerenv"
check_systems "Docker, only /usr/lib/os-release" "docker|unknown|Fedora Linux"
mkdir -p "$ROOT/host/usr/lib"
cp "$EXAMPLES/ubuntu-24.04/os-release" "$ROOT/host/usr/lib/os-release"
check_systems "Docker, /host/usr/lib/os-release is not read" "docker|unknown|Fedora Linux"

# Containers like Docker: the system of the container must never be shown as the system of the host
for kind in docker podman kubernetes systemd-nspawn; do
  for mounted in yes no; do
    new_root "$mounted"
    unset KUBERNETES_SERVICE_HOST
    case "$kind" in
      docker) : > "$ROOT/.dockerenv" ;;
      podman) : > "$ROOT/run/.containerenv" ;;
      kubernetes) KUBERNETES_SERVICE_HOST=10.0.0.1 ;;
      *) printf 'PATH=/bin\0container=%s\0' "$kind" > "$ROOT/proc/1/environ" ;;
    esac
    host="unknown"
    [ "$mounted" = "yes" ] && host="Ubuntu"
    check_systems "$kind, file of the host: $mounted" "$kind|$host|Alpine Linux"
  done
done
unset KUBERNETES_SERVICE_HOST

for kind in lxc lxc-libvirt wsl openvz; do
  systemd-detect-virt() { echo "$kind"; }
  new_root no
  check_systems "$kind is shown as a server" "$kind|Alpine Linux|none"
  new_root yes
  check_systems "$kind with the file of the host" "$kind|Ubuntu|Alpine Linux"
done
systemd-detect-virt() { return 127; }

new_root no
printf 'container=lxc\0' > "$ROOT/proc/1/environ"
check_systems "lxc without systemd-detect-virt" "lxc|Alpine Linux|none"

new_root no
mkdir -p "$ROOT/proc/sys/kernel"
echo "6.6.87.2-microsoft-standard-WSL2" > "$ROOT/proc/sys/kernel/osrelease"
check_systems "wsl without systemd-detect-virt" "wsl|Alpine Linux|none"
: > "$ROOT/.dockerenv"
check_systems "Docker inside WSL" "docker|unknown|Alpine Linux"

new_root yes
check_systems "unknown container" "unknown|Ubuntu|Alpine Linux"
systemd-detect-virt() { echo "none"; return 1; }
check_systems "unknown container, systemd-detect-virt says none" "unknown|Ubuntu|Alpine Linux"
new_root no
check_systems "host, systemd-detect-virt says none" "none|Alpine Linux|none"
systemd-detect-virt() { return 127; }

# --- kernel ---

detect_kernel
check "kernel" "$(uname -s)|$(uname -r)|$(uname -m)" \
  "$SYSTEM_KERNEL_NAME|$SYSTEM_KERNEL_VERSION|$SYSTEM_ARCHITECTURE"
uname() { return 127; }
detect_kernel
check "kernel version without uname" "$(cat /proc/sys/kernel/osrelease)" "$SYSTEM_KERNEL_VERSION"
unset -f uname

# --- CPU ---

INTEL="$EXAMPLES/ubuntu-26.04-intel/cpuinfo-one-cpu"
AMD="$EXAMPLES/amd-not-real/cpuinfo"
ARM="$EXAMPLES/arm-not-real/cpuinfo"
mkdir "$TMP/cpufreq"

# $1: name, $2: cpuinfo file, $3: expected
check_cpu() {
  detect_cpu "$2" "$TMP/cpufreq"
  check "$1" "$3" \
    "$SYSTEM_CPU_LOGICAL_CPU_COUNT|$SYSTEM_CPU_VENDOR|$SYSTEM_CPU_MODEL|$SYSTEM_CPU_FREQ|$SYSTEM_CPU_DETECTION"
}
check_cpu "Intel" "$INTEL" "1|GenuineIntel|12th Gen Intel(R) Core(TM) i7-12700H|1200000000|/proc/cpuinfo"
check_cpu "AMD" "$AMD" "2|AuthenticAMD|AMD EPYC 7763 64-Core Processor|2445404000|/proc/cpuinfo"
check_cpu "ARM without lscpu" "$ARM" "2|unknown|unknown|unknown|unknown"
check_cpu "missing cpuinfo" "$TMP/missing" "unknown|unknown|unknown|unknown|unknown"
check_cpu "empty cpuinfo" "$TMP/empty" "unknown|unknown|unknown|unknown|unknown"

lscpu() { printf 'CPU(s):              2\nOn-line CPU(s) list: 0,1\nVendor ID:           ARM\n  Model name:        Neoverse-N1\n'; }
check_cpu "ARM with lscpu" "$ARM" "2|ARM|Neoverse-N1|unknown|lscpu"
check_cpu "missing cpuinfo with lscpu" "$TMP/missing" "2|ARM|Neoverse-N1|unknown|lscpu"
sed 's/^BogoMIPS/model name\t: ARMv7 Processor rev 3 (v7l)\nBogoMIPS/' "$ARM" > "$TMP/arm-32"
lscpu() { printf 'Vendor ID:  ARM\nModel name: Cortex-A72\n'; }
check_cpu "32-bit ARM with lscpu" "$TMP/arm-32" "2|ARM|Cortex-A72|unknown|lscpu"
lscpu() { return 127; }
check_cpu "32-bit ARM without lscpu" "$TMP/arm-32" "2|unknown|ARMv7 Processor rev 3 (v7l)|unknown|/proc/cpuinfo"
lscpu() { printf 'Vendor ID:  ARM\nModel name: -\n'; }
check_cpu "ARM, lscpu does not know the model" "$ARM" "2|ARM|unknown|unknown|unknown"
lscpu() { return 127; }

echo 4600000 > "$TMP/cpufreq/cpuinfo_max_freq"
check "maximum speed" "4600000000" "$(read_cpu_freq "$INTEL" "$TMP/cpufreq")"
echo 2300000 > "$TMP/cpufreq/base_frequency"
check "base speed" "2300000000" "$(read_cpu_freq "$INTEL" "$TMP/cpufreq")"

# --- memory ---

# $1: name, $2: meminfo file, $3: expected
check_memory() {
  detect_memory "$2"
  check "$1" "$3" "$SYSTEM_TOTAL_RAM|$SYSTEM_FREE_RAM|$SYSTEM_TOTAL_SWAP|$SYSTEM_FREE_SWAP|$SYSTEM_RAM_DETECTION"
}
MEMINFO="$EXAMPLES/ubuntu-26.04-intel/meminfo"
check_memory "memory" "$MEMINFO" "40365846528|19104907264|8589930496|1521995776|/proc/meminfo"
sed -E 's/^(SwapTotal|SwapFree):.*/\1:             0 kB/' "$MEMINFO" > "$TMP/no-swap"
check_memory "no swap" "$TMP/no-swap" "40365846528|19104907264|0|0|/proc/meminfo"
check_memory "missing meminfo" "$TMP/missing" "unknown|unknown|unknown|unknown|unknown"
check_memory "empty meminfo" "$TMP/empty" "unknown|unknown|unknown|unknown|unknown"

# --- virtual machine ---

# $1: name, $2: cpuinfo file, $3: expected
check_virtualization() {
  detect_virtualization "$2"
  check "$1" "$3" "$SYSTEM_VIRTUALIZATION|$SYSTEM_VIRT_DETECTION"
}
check_virtualization "flag hypervisor" "$AMD" "hypervisor|/proc/cpuinfo"
check_virtualization "not a virtual machine" "$INTEL" "none|/proc/cpuinfo"
check_virtualization "virtual machine: ARM without tools" "$ARM" "unknown|unknown"
check_virtualization "virtual machine: missing cpuinfo" "$TMP/missing" "unknown|unknown"
lscpu() { echo "Hypervisor vendor:   KVM"; }
check_virtualization "virtual machine from lscpu" "$AMD" "kvm|lscpu"
systemd-detect-virt() { echo "none"; return 1; }
check_virtualization "systemd-detect-virt says none" "$INTEL" "none|systemd-detect-virt"
systemd-detect-virt() { echo "vm-other"; }
check_virtualization "virtual machine of an unknown kind" "$AMD" "hypervisor|systemd-detect-virt"
systemd-detect-virt() { echo "amazon"; }
check_virtualization "systemd-detect-virt says amazon" "$AMD" "amazon|systemd-detect-virt"

# --- Kubernetes ---

# $1: name, $2: expected
check_kubernetes() {
  detect_kubernetes "$ROOT"
  check "$1" "$2" "$HOST_IS_K8S_NODE"
}
new_root no
echo bash > "$ROOT/proc/1/comm"
check_kubernetes "no Kubernetes" "false"
KUBERNETES_SERVICE_HOST=10.0.0.1
check_kubernetes "Kubernetes: variable" "true"
unset KUBERNETES_SERVICE_HOST
for process in kubelet kubelite k3s-server; do
  echo "$process" > "$ROOT/proc/1/comm"
  check_kubernetes "Kubernetes: process $process" "true"
done
new_root yes
mkdir -p "$ROOT/host/proc/7"
echo kubelet > "$ROOT/host/proc/7/comm"
check_kubernetes "Kubernetes: process of the host" "true"

# --- JSON ---

check "escape_json" 'a \"b\" \\ c' "$(escape_json $'a "b" \\\n\t c')"

exit "$FAILED"

#!/usr/bin/env bash
# Tests of the whole script against a local server. Start: bash test/test_agent.sh

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGENT="$TEST_DIR/../getinfo.sh"
TMP="$(mktemp -d)"
AGENT_PID=""
SERVER_PID=""
trap 'stop_agent; kill $SERVER_PID 2>/dev/null; rm -rf "$TMP"' EXIT
FAILED=0

# Every background job gets its own process group, so "cat | bash" can be stopped as a whole
set -m
stop_agent() {
  if [ -n "$AGENT_PID" ]; then
    kill -- "-$AGENT_PID"
    wait "$AGENT_PID"
    AGENT_PID=""
  fi 2>/dev/null
}

REAL_CURL="$(command -v curl)"
HOTHOST_AGENT_SECRET="test-secret"
HOTHOST_MONITOR_INTERVAL=1
export no_proxy=127.0.0.1
export REAL_CURL HOTHOST_AGENT_SECRET HOTHOST_MONITOR_INTERVAL
unset HOTHOST_TEST_LOAD_ONLY KUBERNETES_SERVICE_HOST

# Only the basic tools: no lscpu, systemd-detect-virt, pgrep or ts
mkdir "$TMP/basic-bin"
for tool in awk bash cat cut df env grep head mktemp ps rm sed sleep tail tr uname wc; do
  ln -s "$(command -v "$tool")" "$TMP/basic-bin/$tool"
done

# $1: name, $2: PATH, $3: command that starts the agent
check_agent() {
  echo "--- $1"
  rm -f "$TMP/port"
  python3 -I "$TEST_DIR/check_requests.py" "$TMP" &
  SERVER_PID=$!
  until [ -s "$TMP/port" ]; do
    kill -0 "$SERVER_PID" 2>/dev/null || { echo "FAIL  the server did not start"; exit 1; }
    sleep 0.1
  done
  HOTHOST_SERVER_BASE="http://127.0.0.1:$(cat "$TMP/port")" PATH="$TEST_DIR/fake-bin:$2" \
    bash -c "$3" > "$TMP/output" 2> "$TMP/errors" &
  AGENT_PID=$!
  wait "$SERVER_PID" || FAILED=1
  stop_agent
  if [ -s "$TMP/errors" ]; then
    echo "FAIL  the agent printed errors:"
    cat "$TMP/errors"
    FAILED=1
  else
    echo "ok    no errors in the output"
  fi
}

# $1: name, $2: expected, $3: Python expression with the received data and process, data2 and process2 (second round)
check_value() {
  local received
  received="$(cd "$TMP" && python3 -I -c "
import json
data, process, data2, process2 = (json.load(open(name + '.json')) for name in ('data', 'process', 'data2', 'process2'))
print($3)")"
  if [ "$2" = "$received" ]; then
    echo "ok    $1"
  else
    echo "FAIL  $1: expected [$2], received [$received]"
    FAILED=1
  fi
}

check_agent "started as a file" "$PATH" "exec bash '$AGENT'"
check_value "kernel version" "$(uname -r)" "data['SYSTEM_KERNEL_VERSION']"
check_value "not an official image" "false" "data['CONTAINER_IS_OFFICIAL_IMAGE']"
[ -f /host/etc/hostname ] || check_value "name of the host" "$(cat /etc/hostname)" "data['HOST_NAME']"

check_agent "started as cat getinfo.sh | bash" "$PATH" "cat '$AGENT' | bash"
check_agent "without lscpu and other tools" "$TMP/basic-bin" "exec bash '$AGENT'"

# The agent in a container, all its files are in another root folder. Names have quotes and backslashes.
ROOT="$TMP/root"
CPUFREQ="$ROOT/sys/devices/system/cpu/cpu0/cpufreq"
mkdir -p "$ROOT/etc" "$ROOT/host/etc" "$ROOT/proc" "$ROOT/host/proc/7" "$CPUFREQ"
: > "$ROOT/.dockerenv"
printf 'NAME="Host \\"A\\" \\\\ 1"\nVERSION_ID=7\n' > "$ROOT/host/etc/os-release"
printf 'NAME="Container"\n' > "$ROOT/etc/os-release"
echo 'server "C" \ 3' > "$ROOT/host/etc/hostname"
printf 'processor : 0\nmodel name : CPU "B" \\ 2\nflags : fpu hypervisor\n' > "$ROOT/proc/cpuinfo"
echo 3333000 > "$CPUFREQ/base_frequency"
echo kubelet > "$ROOT/host/proc/7/comm"
printf 'MemTotal: 1000 kB\nMemAvailable: 800 kB\nSwapTotal: 500 kB\nSwapFree: 100 kB\n' > "$ROOT/proc/meminfo"

# Puts the root folder into the calls of detect_... and into the paths of the host name
sed -e "/^ *detect_[a-z]* /s| /| $ROOT/|g" -e "/^detect_/s|\"\"|\"$ROOT\"|" \
  -e "/hostname/s|/host/etc/|$ROOT/host/etc/|" \
  "$AGENT" > "$TMP/other-root.sh"

# Prints 150 processes. After the first round the free memory goes from 80% to 79.9%.
mkdir "$TMP/many-processes"
cat > "$TMP/many-processes/ps" <<END
#!/usr/bin/env bash
sed 's/800 kB/799 kB/' "$ROOT/proc/meminfo" > "$ROOT/proc/meminfo.new"
mv "$ROOT/proc/meminfo.new" "$ROOT/proc/meminfo"
echo "RSS COMMAND"
for i in {1150..1001}; do echo "\$i process"; done
END
chmod +x "$TMP/many-processes/ps"
ln -s "$(command -v mv)" "$TMP/basic-bin/mv"

check_agent "container with other files" "$TMP/many-processes:$TMP/basic-bin" \
  "exec bash '$TMP/other-root.sh'"
check_value "system of the host" 'Host "A" \ 1|7' "data['HOST_OS_NAME'] + '|' + data['HOST_OS_VERSION']"
check_value "system of the container" "Container|unknown" \
  "data['CONTAINER_OS_NAME'] + '|' + data['CONTAINER_OS_VERSION']"
check_value "name of the host, with quotes" 'server "C" \ 3' "data['HOST_NAME']"
check_value "CPU model" 'CPU "B" \ 2' "data['SYSTEM_CPU_MODEL']"
check_value "CPU speed" "3333000000" "data['SYSTEM_CPU_FREQ']"
check_value "virtual machine" "hypervisor" "data['SYSTEM_VIRTUALIZATION']"
check_value "Kubernetes" "true" "data['HOST_IS_K8S_NODE']"
check_value "memory is read in every round" "819200|818176" "data['SYSTEM_FREE_RAM'] + '|' + data2['SYSTEM_FREE_RAM']"
check_value "total and free swap" "512000|102400" "data['SYSTEM_TOTAL_SWAP'] + '|' + data['SYSTEM_FREE_SWAP']"
check_value "80% of memory is free: 100 processes" "100" "len(process['PROCESS'])"
check_value "less than 80% is free: 10 processes" "10" "len(process2['PROCESS'])"

sed 's|detect_memory /proc/meminfo|detect_memory /missing|' "$AGENT" > "$TMP/unknown-memory.sh"
check_agent "memory is unknown" "$TMP/many-processes:$PATH" "exec bash '$TMP/unknown-memory.sh'"
check_value "memory" "unknown|unknown" "data['SYSTEM_TOTAL_RAM'] + '|' + data['SYSTEM_FREE_RAM']"
check_value "number of processes" "100" "len(process['PROCESS'])"

exit "$FAILED"

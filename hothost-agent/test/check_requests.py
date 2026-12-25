"""Local server for the tests: receives two rounds of requests from the agent and checks them.

Usage: check_requests.py FOLDER. The port is written to FOLDER/port, the requests to FOLDER/*.json.
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

FIELDS = """
CONTAINER_OS_NAME CONTAINER_OS_ID CONTAINER_OS_ID_LIKE CONTAINER_OS_VERSION CONTAINER_OS_VERSION_ID
CONTAINER_OS_DETECTION CONTAINER_IS_OFFICIAL_IMAGE HOST_NAME HOST_OS_NAME HOST_OS_ID HOST_OS_ID_LIKE
HOST_OS_VERSION HOST_OS_VERSION_ID HOST_OS_DETECTION HOST_IS_K8S_NODE SYSTEM_KERNEL_NAME
SYSTEM_KERNEL_VERSION SYSTEM_ARCHITECTURE SYSTEM_VIRTUALIZATION SYSTEM_VIRT_DETECTION SYSTEM_CONTAINER
SYSTEM_CONTAINER_DETECTION SYSTEM_CPU_LOGICAL_CPU_COUNT SYSTEM_CPU_VENDOR SYSTEM_CPU_MODEL SYSTEM_CPU_FREQ
SYSTEM_CPU_DETECTION SYSTEM_TOTAL_RAM SYSTEM_FREE_RAM SYSTEM_TOTAL_SWAP SYSTEM_FREE_SWAP
SYSTEM_RAM_DETECTION SYSTEM_TOTAL_DISK_SIZE SYSTEM_DISK_DETECTION INSTANCE_CLOUD_TYPE
INSTANCE_CLOUD_INSTANCE_TYPE INSTANCE_CLOUD_INSTANCE_REGION DISK_USED DISK_AVAIL HOST_PUBLIC_IP
HOST_PUBLIC_IP_FALLBACK HOST_PUBLIC_IP_COUNTRY MONITOR_INTERVAL
""".split()
ALWAYS_EMPTY = {"SYSTEM_TOTAL_DISK_SIZE", "SYSTEM_DISK_DETECTION"}
EXPECTED_PATHS = ["/api/data/test-secret", "/api/process/test-secret"] * 2

folder = sys.argv[1]
requests = []
failed = False


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        requests.append((self.path, body))
        self.send_response(200)
        self.end_headers()

    def log_message(self, *args):
        pass


def check(name, ok, details=""):
    global failed
    print(f"ok    {name}" if ok else f"FAIL  {name}: {details}")
    failed = failed or not ok


server = HTTPServer(("127.0.0.1", 0), Handler)
server.timeout = 30
with open(f"{folder}/port.tmp", "w") as file:
    file.write(str(server.server_port))
os.rename(f"{folder}/port.tmp", f"{folder}/port")

while len(requests) < 4:
    before = len(requests)
    server.handle_request()
    if len(requests) == before:
        break

paths = [path for path, _ in requests]
check("two rounds of requests", paths == EXPECTED_PATHS, paths)

# The files are data.json and process.json for the first round, data2.json and process2.json for the second
for number, (path, body) in enumerate(requests):
    name = path.split("/")[2] + ("2" if number > 1 else "")
    with open(f"{folder}/{name}.json", "wb") as file:
        file.write(body)
    try:
        values = json.loads(body)
    except ValueError as error:
        check(f"{name}: correct JSON", False, error)
        continue
    check(f"{name}: correct JSON", True)
    if name.startswith("data"):
        check(f"{name}: 43 fields", len(FIELDS) == 43 and sorted(values) == sorted(FIELDS),
              set(values) ^ set(FIELDS))
        empty = [key for key, value in values.items() if value == "" and key not in ALWAYS_EMPTY]
        check(f"{name}: no empty values", not empty, empty)
    else:
        check(f"{name}: list is not empty", any(values["PROCESS"]), values["PROCESS"])

restarts = [body.count(b'"IS_RESTART":"1"') for path, body in requests if "process" in path]
check("process: only the first round is a restart", restarts == [1, 0], restarts)

sys.exit(failed)

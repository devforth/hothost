#!/usr/bin/env bash
# Runs all tests. Needs bash, curl, ps and python3, no internet.

cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1
FAILED=0
bash ./test_functions.sh || FAILED=1
bash ./test_agent.sh || FAILED=1

if [ "$FAILED" -eq 0 ]; then
  echo "All tests passed"
else
  echo "Some tests FAILED"
fi
exit "$FAILED"

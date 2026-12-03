#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
IFS= read -r title
cat >/dev/null
case "$title" in
  'Task: Normalize dates') example=normalize-date ;;
  'Task: Parse durations') example=parse-durations ;;
  *) echo "No fixture for this task" >&2; exit 1 ;;
esac

node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).files["solution.py"])' \
  "$root/examples/$example/delivery.json"

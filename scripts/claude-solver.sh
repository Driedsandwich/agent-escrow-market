#!/usr/bin/env bash
# Worker "brain" backed by Claude Code in print mode. Reads the solver prompt on stdin and
# prints only the entrypoint file. Runs in an empty temporary folder with no tools.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -f "$work/prompt.txt"; rmdir "$work" 2>/dev/null || true' EXIT
cat > "$work/prompt.txt"
cd "$work"
claude -p --model "${AEM_CLAUDE_MODEL:-sonnet}" --tools "" < prompt.txt \
  | sed -e '/^```/d'

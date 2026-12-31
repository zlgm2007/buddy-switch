#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/gateway.inc"

mkdir -p "$STATE_DIR"
if [[ -n "$PID" ]]; then
  echo "$PID" > "$PID_FILE"
  echo "Buddy Switch is already running (PID: $PID)"
  exit 0
fi
cd "$ROOT_DIR"
nohup node "$ROOT_DIR/src/index.ts" serve >> "$LOG_FILE" 2>&1 &
NEW_PID=$!
echo "$NEW_PID" > "$PID_FILE"

for _ in {1..50}; do
  kill -0 "$NEW_PID" 2>/dev/null || break
  if listeners | grep -qx "$NEW_PID"; then
    echo "Buddy Switch started (PID: $NEW_PID)"
    echo "Web Console: http://127.0.0.1:$PORT/"
    echo "Log file   : $LOG_FILE"
    exit 0
  fi
  sleep 0.1
done
if kill -0 "$NEW_PID" 2>/dev/null; then
  echo "PID $NEW_PID is alive but not listening on $PORT. Check $LOG_FILE" >&2
else
  rm -f "$PID_FILE"
  echo "Failed to start Buddy Switch. Recent logs:" >&2
  tail -n 20 "$LOG_FILE" >&2 || true
fi
exit 1

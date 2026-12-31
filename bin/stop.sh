#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/gateway.inc"

# Guarantee Claude Code is back on the native Anthropic API after stopping, even if the
# gateway had to be SIGKILLed (in which case its own exit hooks could not run) or the
# running process is an older version without restore logic.
# --keep-desired keeps the "switched on" intent so the next start.sh re-applies automatically.
restore_claude_native() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Warning: node not found, skip Claude Code settings restore" >&2
    return 0
  fi
  local out summary
  out="$(node "$ROOT_DIR/src/index.ts" native-restore --keep-desired --reason "bin/stop.sh" 2>/dev/null || true)"
  summary="$(printf '%s' "$out" | node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try {
        const r = JSON.parse(s);
        console.log(`restored=${r.restored} skipped=${r.skipped ?? "-"} modeAfter=${r.modeAfter}`);
      } catch {
        console.log("(no output)");
      }
    });
  ' 2>/dev/null || echo "(parse failed)")"
  echo "Claude Code settings native check: $summary"
}

if [[ -z "$PID" ]]; then
  rm -f "$PID_FILE"
  echo "Buddy Switch is not running"
  restore_claude_native
  exit 0
fi
if [[ "$PID" == "$MANAGED" ]]; then
  launchctl remove "$LABEL"
else
  kill -TERM "$PID" 2>/dev/null || true
fi
for _ in {1..10}; do
  if ! kill -0 "$PID" 2>/dev/null && [[ -z "$(listeners)" ]]; then
    rm -f "$PID_FILE"
    echo "Buddy Switch stopped (PID: $PID)"
    restore_claude_native
    exit 0
  fi
  sleep 0.5
done

if is_gateway "$PID"; then
  kill -KILL "$PID"
  sleep 0.5
fi
if kill -0 "$PID" 2>/dev/null || [[ -n "$(listeners)" ]]; then
  echo "Could not confirm shutdown on port $PORT" >&2
  exit 1
fi
rm -f "$PID_FILE"
echo "Buddy Switch force-stopped (PID: $PID)"
restore_claude_native

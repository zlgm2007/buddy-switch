# Shared by start.sh and stop.sh. Keep the existing state directory on upgrades.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
STATE_DIR="$HOME/.buddy2"
PID_FILE="$STATE_DIR/buddy2.pid"
LOG_FILE="$STATE_DIR/buddy2.log"
LABEL=local.buddy2.gateway.session
PORT="$(node -e '
  const file = process.argv[1], fs = require("fs");
  const port = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,"utf8")).port ?? 3456 : 3456;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid gateway port");
  console.log(port);
' "$STATE_DIR/config.json")"
command -v lsof >/dev/null || { echo "Missing lsof" >&2; exit 1; }
ps -p "$$" -o pid= >/dev/null || { echo "Cannot inspect processes" >&2; exit 1; }

is_gateway() {
  local line cwd entry
  [[ "$1" =~ ^[1-9][0-9]*$ ]] || return 1
  line="$(ps -ww -p "$1" -o command= 2>/dev/null)" || return 1
  # argv keeps the original path after a directory rename. Verify cwd as well.
  cwd="$(lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')" || return 1
  [[ "$cwd" == "$ROOT_DIR" ]] || return 1
  for entry in "$ROOT_DIR/src/index.ts" "${ROOT_DIR%/*}/buddy2/src/index.ts" src/index.ts ./src/index.ts; do
    [[ "$line" == "node $entry serve" || "$line" == */"node $entry serve" ]] && return 0
  done
  return 1
}

listeners() {
  lsof -nP -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true
}
MANAGED="$(launchctl list "$LABEL" 2>/dev/null | awk '/"PID" =/ {sub(/;/,"",$3); print $3}' || true)"
PID=""
for candidate in "$MANAGED" "$(cat "$PID_FILE" 2>/dev/null || true)" $(listeners); do
  if is_gateway "$candidate"; then PID="$candidate"; break; fi
done
if [[ -z "$PID" && -n "$(listeners)" ]]; then
  echo "Port $PORT is occupied by an unverified process. No process was stopped." >&2
  exit 1
fi

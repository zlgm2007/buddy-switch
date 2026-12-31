#!/usr/bin/env bash
# One-command verification for T-78:
#   "开启 buddy-switch -> 关闭 buddy-switch -> Claude Code 配置恢复为 Anthropic 原生（无本地代理残留）"
# All scenarios run in isolated mktemp HOME directories; the real ~/.claude and ~/.cc-switch are
# never touched. Exit code 0 = all checks passed.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT_DIR"

NODE_BIN="${NODE_BIN:-$(command -v node)}"
echo "== buddy-switch T-78 native-restore verification =="
echo "repo: $ROOT_DIR"
echo "node: $("$NODE_BIN" --version) ($NODE_BIN)"
echo

"$NODE_BIN" --test --test-reporter=spec \
  test/claude-lifecycle.test.ts \
  test/cc-switch-repair.test.ts

echo
echo "== all native-restore scenarios passed =="

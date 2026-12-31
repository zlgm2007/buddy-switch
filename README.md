# buddy-switch

面向 **Claude Code** 等智能体的本地模型网关与可视化切换控制台（类 `cc-switch`），用于将 **WorkBuddy / CodeBuddy 内置模型** 及自定义 OpenAI / Anthropic 兼容模型池统一共享给多智能体使用，完全独立运行、不影响豆包等本机其他智能体。

## 核心特性

- **WorkBuddy / CodeBuddy 官方引擎桥接**：自动检测本机 `@tencent-ai/codebuddy-code` 安装与授权状态（支持 Web 端一键安装与 `codebuddy --acp` 浏览器授权），登录后自动解锁内置模型（`hy4`、`deepseek-v4.1-flash`、`glm-5.3-flash` 等）。
- **自定义模型池同步**：支持同步 WorkBuddy 本地 `models.json` 自定义模型，并在源配置删除模型时自动清理残留条目。
- **Anthropic ↔ OpenAI / CLI 协议适配**：本地监听 `http://127.0.0.1:3456`，完整兼容 Claude Code 所需的 `/v1/messages`（SSE 流式、`tool_use`/`tool_calls`、自动剥离 `thinking` 块）与 `/v1/messages/count_tokens`。
- **Web 控制台 & 用量统计**：
  - 控制台 `http://127.0.0.1:3456/`：模型筛选、热切换、一键应用到 `~/.claude/settings.json`（自动备份）。
  - 用量统计 `http://127.0.0.1:3456/analytics`：按 **智能体 × 模型** 维度统计请求量、输入/输出 Tokens 与最近调用记录。

## 界面预览

![模型控制台界面](doc/images/model-console.png)

> 模型控制台（`http://127.0.0.1:3456/`）：查看当前主模型 / 后台模型与 Claude Code 绑定状态，筛选并热切换模型，一键应用到 Claude Code 或关闭并还原原生 API。

## 快速开始

> 运行环境要求：**Node.js >= 22.18.0**（已验证 `v24.14.0`，零第三方运行时依赖）。

```bash
# 1. 启动后台服务
./bin/start.sh

# 2. 打开浏览器控制台完成引导（检测/安装/登录 WorkBuddy、选择模型、应用到 Claude Code）
open http://127.0.0.1:3456/

# 3. 停止或重启服务
./bin/stop.sh
./bin/reset.sh
```

### 常用 CLI 命令

```bash
node src/index.ts import-workbuddy   # 同步 WorkBuddy models.json 与 CodeBuddy 内置模型
node src/index.ts list               # 查看已加载模型列表
node src/index.ts switch <id>        # 热切换主模型（无需重启网关与 Claude Code）
node src/index.ts claude-apply       # 备份并写入 ~/.claude/settings.json（同时记录原生基线）
node src/index.ts native-restore     # 立即还原 ~/.claude/settings.json 为 Anthropic 原生，并取消自动绑定
node src/index.ts claude-status      # 查看 Claude Code 绑定模式 / 基线 / 最近一次还原
node src/index.ts cc-switch-check    # 只读检查 cc-switch 数据库里是否残留 buddy-switch 的 base_url / 令牌
node src/index.ts cc-switch-repair --apply   # 先备份 cc-switch 数据库，再清理残留（建议先退出 cc-switch）
node src/index.ts status             # 查看当前激活模型与累计用量
npm test                             # 运行全部单元测试（含关闭还原生命周期测试）
./bin/verify-native.sh               # 一键运行「关闭 buddy-switch 即还原原生 API」验证（使用临时 HOME，不碰真实 ~/.claude）
```

## 关闭 buddy-switch 后自动回到 Anthropic 原生 API

> 根因、证据与修复细节见 [doc/root-cause-502-restore-native.md](doc/root-cause-502-restore-native.md)。

`buddy-switch` 只在「应用到 Claude Code」时改写 `~/.claude/settings.json` 的 `env`（`ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`、`ANTHROPIC_API_KEY`、`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`）。从 v0.2（T-78）开始，**任何关闭路径都会把它还原为不指向本地代理的原生配置**：

| 关闭路径 | 还原机制 |
| :--- | :--- |
| 正常退出 / `Ctrl-C` / `kill -TERM` / `kill -SIGINT` / 终端关闭 (`SIGHUP`) | `serve` 进程注册的信号处理器同步调用 `restoreClaudeNativeSettings()` 后再退出（`src/index.ts`）；`desired` 保持 `true`，下次启动会自动重新绑定 |
| `./bin/stop.sh`（含 `reset.sh`） | 先走优雅停止；无论进程是新版还是旧版、哪怕最后被迫 `kill -KILL`，脚本末尾都会再执行 `native-restore --keep-desired` 兜底 |
| 进程被 `kill -9` / 崩溃 / 未走退出钩子 | `serve` 启动时派生一个 detached 看门狗进程（`__guardian --parent <pid>`），每 250ms 检查网关进程是否存活；父进程消失且 `~/.buddy2/claude-state.json` 仍记录「由该 pid 绑定」时立即还原，结果写入 `~/.buddy2/guardian.log` |
| Web 控制台「关闭并还原原生 API」按钮 | `POST /api/claude/restore-native`（别名 `/api/claude/restore`）：立即还原，并把 `desired` 置为 `false`，之后启动网关也不会自动改写 Claude Code 配置 |
| CLI `native-restore` / `claude-restore` | 手动恢复；默认 `desired=false`（`stop.sh` 用 `--keep-desired` 保留重启自动绑定） |
| 异常残留（断电、看门狗也被杀） | 下次 `serve` 启动时自动对账：`desired=false` 但配置仍指向 buddy-switch → 启动即还原（reconcile: `restored-residual`）；也可以随时执行 `node src/index.ts native-restore` 一键恢复 |
| 启动时端口被占用（`EADDRINUSE`） | 刚写入的绑定立即回滚为原生配置，不留下悬空指向 |

还原目标与安全边界：

- **基线只记录一次**：首次改写前把用户自己的 `~/.claude/settings.json` 原文保存到 `~/.buddy2/claude-native-baseline.json`（`source=current-before-apply`）。之后重复「应用」不会覆盖基线，也不会再生成一堆已被污染的 `settings.json.bak.*`。
- **老版本遗留的污染现场**（没有基线文件、历史 `.bak.*` 全是 3456/15721 配置）：优先从历史 `.bak.*` 里找一份干净的原生 Anthropic 快照（无 `ANTHROPIC_BASE_URL` 或官方 `api.anthropic.com`）；找不到就剥离全部 `ANTHROPIC_*` 与 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` 合成原生配置（`source=synthesized-native-from-contaminated`）。退出时若基线本身是其他本地代理（如 `127.0.0.1:15721`）或 buddy-switch，则改写为原生，绝不把本地代理地址写回。
- **不抢别的工具的配置**：如果退出时 `~/.claude/settings.json` 已经不再指向 buddy-switch（例如 cc-switch 接管写成了 `127.0.0.1:15721`），还原会跳过（`skipped: not-owned-by-buddy-switch`）并把 `desired` 置 `false`，避免两个工具互相覆盖。
- **归档**：每次还原前把被替换掉的 buddy-switch 配置另存到 `~/.buddy2/claude-backups/buddy-settings.<ts>.json`，可随时手工回滚。
- **cc-switch**：buddy-switch 从不直接写 cc-switch 的数据库；但 cc-switch 会把当时的 live `settings.json`（可能正是 buddy-switch 的 3456 配置）当作"原配置"备份，甚至把 `sk-buddy2-local` 写进它的 provider。`buddy2 cc-switch-check` 可只读体检，`buddy2 cc-switch-repair --apply` 会先 `.backup` 一份 `~/.cc-switch/backups/db_backup_before_buddy_repair_*.db` 再清理残留（建议先退出 cc-switch 应用）。清理会移除被污染的 `ANTHROPIC_AUTH_TOKEN=sk-buddy2-local`，若仍要使用该 provider，请在 cc-switch 界面重新填入真实的 API Key。

### 手动验证：关闭 buddy-switch 后 Claude Code 走 Anthropic 原生

```bash
cd /Users/zhouliang/Desktop/work/buddy-switch

# 0) 先备份真实配置（可选，任何 apply 之前工具本身也会记录基线）
cp ~/.claude/settings.json ~/.buddy2/backups/claude-settings.manual-$(date +%s).json

# 1) 启动网关并绑定
./bin/start.sh
curl -s -X POST http://127.0.0.1:3456/api/claude/apply | python3 -m json.tool
grep -E "ANTHROPIC_BASE_URL|ANTHROPIC_AUTH_TOKEN" ~/.claude/settings.json
#    预期：ANTHROPIC_BASE_URL = http://127.0.0.1:3456，ANTHROPIC_AUTH_TOKEN = sk-buddy2-local

# 2) 关闭网关
./bin/stop.sh
#    预期输出包含：Claude Code settings native check: restored=true skipped=- modeAfter=native

# 3) 检查配置已还原
cat ~/.claude/settings.json
#    预期：不再出现 127.0.0.1 / 3456 / sk-buddy2-local / ANTHROPIC_BASE_URL；
#          恢复为第 0 步之前的原生内容（没有基线时为 {"env": {}, "includeCoAuthoredBy": false} 这类原生配置）
node src/index.ts claude-status
#    预期：{"mode":"native", ..., "desiredActive":true, ...}

# 4) 端口已关闭，配置也不再指向它
curl -sS -m 2 http://127.0.0.1:3456/health || echo "3456 closed (expected)"
#    预期：输出 "3456 closed (expected)"（connection refused），而 Claude Code 已改走 https://api.anthropic.com

# 5) 崩溃兜底（kill -9）
./bin/start.sh && curl -s -X POST http://127.0.0.1:3456/api/claude/apply >/dev/null
kill -9 "$(cat ~/.buddy2/buddy2.pid)"; sleep 1
cat ~/.claude/settings.json && cat ~/.buddy2/guardian.log
#    预期：配置已是原生；guardian.log 新增一行 "restored=true skipped=- modeAfter=native"
```

在 Claude Code 里也可以用 `/status` 确认：`ANTHROPIC_BASE_URL` 不再出现（或为官方 `https://api.anthropic.com`），模型不再显示 `cb-*` / `buddy2` 标签；重启一个 Claude Code 会话即可（已打开的会话需要重启才会重新读取 `settings.json`）。

自动化验证（推荐，安全性最高——全部在 `mktemp` 临时 HOME 中执行，不会改动真实 `~/.claude`）：

```bash
./bin/verify-native.sh
```

## 目录结构

```text
buddy-switch/
├── bin/                # start.sh / stop.sh / reset.sh / verify-native.sh 运维与验证脚本
├── doc/                # 技术概要设计文档、T-78 根因报告与 evidence/ 证据
├── src/
│   ├── claude/         # Claude Code settings.json 生命周期：原生基线、退出还原、启动对账、崩溃看门狗
│   ├── config/         # 配置持久化、WorkBuddy 导入、CodeBuddy 安装与 ACP 鉴权
│   ├── proxy/          # 本地 HTTP 网关、协议转换、CLI 无头桥接、Token 估算
│   ├── web/            # 自包含 Web 控制台与用量统计页面
│   └── index.ts        # CLI 入口
└── test/               # node:test 单元测试
```

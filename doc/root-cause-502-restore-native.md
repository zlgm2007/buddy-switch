# T-78 根因定位与修复报告：关闭 buddy-switch 后 Claude Code 持续 502

- 项目：`/Users/zhouliang/Desktop/work/buddy-switch`
- 日期：2026-12-31
- 相关证据目录：`doc/evidence/`

## 1. 结论（一句话）

**直接根因：buddy-switch 对 `~/.claude/settings.json` 只做「一次性单向改写」，不存在任何还原路径。** 通过控制台/CLI「应用到 Claude Code」后，`ANTHROPIC_BASE_URL` 被写成 `http://127.0.0.1:3456`、令牌写成 `sk-buddy2-local`、`ANTHROPIC_API_KEY` 被清空、模型槽位被写成 `cb-*`；而网关正常退出、`SIGTERM`/`SIGINT`/`SIGHUP`、`kill -9`、崩溃、`bin/stop.sh` 以及 Web 控制台都没有把配置还原。退出后 Claude Code 仍把请求发往已关闭的 3456 端口 → 连接失败/重试；cc-switch 接管后进一步把这份 3456 配置当作"原配置"快照、并把 `sk-buddy2-local` 混进了它的 DeepSeek provider，于是出现持续的 502。

buddy-switch 从未直接写 cc-switch 的数据库（全仓库 grep 无 `cc-switch` DB 写入代码），cc-switch 侧的污染是其自身对 live `settings.json` 做快照/复制的结果，属于**二次放大**。

## 2. 实现原理与被改写的配置字段

`buddy-switch`（代码内称 buddy2）的核心：

- 本地网关默认监听 `127.0.0.1:3456`（`~/.buddy2/config.json`：`port/host/localToken`，`src/config/store.ts:6-19`）。
- 「应用到 Claude Code」= `applyClaudeSettings()`（修复前 `src/claude/settings.ts:60-103`），把 `~/.claude/settings.json` 的 `env` 覆盖为：

| 字段 | 写入值 | 修复前位置 |
| :--- | :--- | :--- |
| `ANTHROPIC_BASE_URL` | `http://127.0.0.1:3456`（`http://${config.host}:${config.port}`） | `src/claude/settings.ts:87` |
| `ANTHROPIC_AUTH_TOKEN` | `sk-buddy2-local`（`config.localToken`） | `src/claude/settings.ts:88` |
| `ANTHROPIC_API_KEY` | `""`（**清空**了用户原有值） | `src/claude/settings.ts:89` |
| `ANTHROPIC_MODEL` | 当前 provider id，如 `cb-deepseek-v4.1-flash` | `src/claude/settings.ts:90` |
| `ANTHROPIC_DEFAULT_OPUS_MODEL` / `_SONNET_MODEL` | 同上 | `src/claude/settings.ts:91-92` |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL` | haiku provider id 或主 provider | `src/claude/settings.ts:93` |
| `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` | `"1"` | `src/claude/settings.ts:94` |
| 整文件 | `JSON.stringify(updated)` 直接覆盖写 | `src/claude/settings.ts:102` |

> 以上行号均为**修复前**版本（T-78 提交前）的行号；修复后的对应实现见 `src/claude/settings.ts` 的 `applyClaudeSettings` / `restoreClaudeNativeSettings`。

## 3. 根因链（逐条带代码位置与证据）

### 3.1 退出路径完全没有还原

- `serve` 分支（修复前 `src/index.ts:51-60`）只做 `createProxyServer()` + `server.listen()`，**没有注册** `SIGINT` / `SIGTERM` / `SIGHUP` / `beforeExit` / `exit` / `uncaughtException` 任何处理器；全仓库 grep `SIGTERM|SIGINT|process.on` 在 `src/` 下无任何网关生命周期处理（只有杀子进程 codebuddy 用到的 `child.kill('SIGTERM')`）。
- `bin/stop.sh`（修复前 `bin/stop.sh:10-14, 24-27`）：`kill -TERM "$PID"`，10 次轮询未退出则 `kill -KILL "$PID"`，**从未调用任何还原逻辑**。
- Web 控制台只有「应用到 Claude Code」（修复前 `src/web/console.ts:145`、`503-509` `applyToClaude()` → `POST /api/claude/apply`），没有「关闭/断开/还原原生」按钮；服务端只有 `POST /api/claude/apply`（修复前 `src/proxy/server.ts:315-318`），**不存在 restore 路由**。
- 全仓库没有 `restore`/还原函数（grep 无结果）。

### 3.2 备份是「单向」的，无法用于还原，而且会被污染覆盖

修复前每次 `applyClaudeSettings()` 都会把**当前** `settings.json` 复制成 `settings.json.bak.<Date.now()>`（`src/claude/settings.ts:69-74`），但：

1. 没有任何代码读取这些 `.bak` 进行还原；
2. 没有记录「第一次应用之前」的干净快照：第二次及以后 apply 时，备份的已经是 buddy-switch 自己写过的配置。

本机实测（`~/.claude/settings.json.bak.*`，时间均为 2026-12-31）：

| 备份文件 | 内容 |
| :--- | :--- |
| `settings.json.bak-20261115-154450` | cc-switch 本地代理 `http://127.0.0.1:15721` + `PROXY_MANAGED` |
| `settings.json.bak.1798697206680`（14:06） | 同上（15721 代理配置） |
| `settings.json.bak.1798697584482`（14:13）起直到 `1798707109605`（16:51） | **全部**含 `ANTHROPIC_BASE_URL=http://127.0.0.1:3456`、`ANTHROPIC_AUTH_TOKEN=sk-buddy2-local` |
| 其中 `bak.1798698548860`（14:29） | DeepSeek 远端直连（`https://api.deepseek.com/anthropic`），非 Anthropic 原生 |

即：**用户第一次 apply 之前的原生配置从未被保留**，事后也无法从 `.bak.*` 找回干净的原生配置。

### 3.3 复现：关闭后仍指向 3456，端口已关闭 → 连接失败/重试

修复前 `~/.claude/settings.json`（`doc/evidence/real-claude-settings.before-repair.json`）：

```json
{
  "env": {
    "ANTHROPIC_API_KEY": "",
    "ANTHROPIC_AUTH_TOKEN": "sk-buddy2-local",
    "ANTHROPIC_BASE_URL": "http://127.0.0.1:3456",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "cb-deepseek-v4.1-flash",
    ...
    "ANTHROPIC_MODEL": "cb-deepseek-v4.1-flash"
  },
  "includeCoAuthoredBy": false
}
```

网关进程停止（`lsof -iTCP:3456 -sTCP:LISTEN` 无结果）后，配置仍是上面的内容；对 3456 的请求得到 `curl: (7) Failed to connect to 127.0.0.1 port 3456 ... Couldn't connect to server`（见 `doc/evidence/real-machine-verification.txt` 第 [0] 段）。Claude Code 按 `ANTHROPIC_BASE_URL` 继续请求这个已关闭的本地端口，连接失败后不断重试。

### 3.4 cc-switch 侧的二次放大（本机实测 502 日志）

证据全文：`doc/evidence/cc-switch-contamination.before-repair.txt`（只读查询 `~/.cc-switch/cc-switch.db`）。

1. **cc-switch 代理运行中**：`proxy_config` 中 claude `proxy_enabled=1`，监听 `127.0.0.1:15721`。
2. **cc-switch 把 buddy-switch 的 3456 配置当成"原配置"备份**：`proxy_live_backup(original_config)` 在 `2026-12-31T08:49:00Z` 快照下来的正是 3456 配置：
   `{"env":{"ANTHROPIC_AUTH_TOKEN":"sk-buddy2-local","ANTHROPIC_BASE_URL":"http://127.0.0.1:3456","ANTHROPIC_DEFAULT_HAIKU_MODEL":"cb-deepseek-v4.1-flash",...}}`
   → 以后只要在 cc-switch 里关闭本地代理并"恢复原配置"，写回的仍是已关闭的 3456。
3. **cc-switch 当前 provider `DeepSeek`（id `207522dc-6676-43d5-8dfa-f972344af8ee`，`is_current=1`）被混入 buddy-switch 本地令牌**：
   `settings_config` 中 `ANTHROPIC_AUTH_TOKEN = "sk-buddy2-local"`（应为用户真实的 DeepSeek Key），`ANTHROPIC_BASE_URL = https://api.deepseek.com/anthropic`。
4. **cc-switch 代理日志中持续 502**：`proxy_request_logs` 在 16:50–16:54 共 **45 条 `status_code=502`**，`error_message = 转发失败: 上游请求失败: client error (SendRequest)`，`request_model` 多为 `claude-sonnet-4-6`（被映射到 `deepseek-flash`）；`provider_health` 中该 provider `is_healthy=0, consecutive_failures=26, last_failure_at=2026-12-31T08:54:14Z`。
   说明：令牌被污染是可确证的事实；`client error (SendRequest)` 表明 cc-switch 到 `api.deepseek.com` 的连接失败被包装成 502 返回给 Claude Code，可能叠加了网络/上游因素，但"buddy-switch 残留 + 令牌污染"使这条链路即使连通也无法正常鉴权。
5. **两个工具互相覆盖同一个文件**：16:49 cc-switch 把 `~/.claude/settings.json` 改成 15721 的代理配置；16:51 buddy-switch 又一次 apply 把它覆盖回 3456（这次 apply 生成的备份 `settings.json.bak.1798707109605` 正好是 cc-switch 的 15721 配置）。二者都没有所有权判断。

## 4. 修复方案（T-78）

### 4.1 配置生命周期（`src/claude/settings.ts` 重写）

新增/修改：

- **原生基线（只记录一次）** `~/.buddy2/claude-native-baseline.json`
  - 第一次 apply 时保存用户原始 `settings.json` 原文（`source=current-before-apply`）；已存在则永不覆盖 → 重复 apply 不会再破坏干净快照。
  - 老版本遗留现场（无基线）：优先取历史 `.bak.*` 中最新的一份**原生 Anthropic** 快照（无 `ANTHROPIC_BASE_URL` 或官方 `api.anthropic.com`，`source=legacy-backup:<file>`）；找不到则剥离全部 `ANTHROPIC_*` 与 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` 合成原生配置（`source=synthesized-native-from-contaminated`）。
- **生命周期状态** `~/.buddy2/claude-state.json`：`desired`（用户是否希望绑定）/ `appliedAt` / `appliedByPid` / 最近还原信息。
- **写文件原子化**（临时文件 + rename），避免崩溃时写坏 `settings.json`。
- **不再制造污染备份**：只有当当前配置不属于 buddy-switch 时才生成 `~/.claude/settings.json.bak.<ts>` 审计副本。
- **还原** `restoreClaudeNativeSettings({reason, desired?, expectedPid?})`：
  - 仅当当前配置确实指向 buddy-switch（`pointsToBuddySwitch`：端口等于网关端口或令牌等于 `localToken`）才还原；若已被 cc-switch/用户改写为其他配置（如 15721）则跳过（`skipped: not-owned-by-buddy-switch`）并让出所有权（`desired=false`），不覆盖别人。
  - 还原目标：干净基线（且必须是原生/非本地代理）；否则剥离 `ANTHROPIC_*` 合成原生。**绝不把基线里残留的本地代理地址写回。**
  - 幂等；还原前把被替换的 buddy-switch 配置归档到 `~/.buddy2/claude-backups/buddy-settings.<ts>.json`。
- **启动对账** `reconcileClaudeOnStartup()`（`serve` 启动时）：
  - `desired=true`（上次是开启状态，含崩溃/kill 残留）→ 重新 apply（`reapplied`）；
  - `desired=false` 但配置仍指向 buddy-switch（异常残留）→ 立即还原（`restored-residual`）；
  - 无状态文件的老版本升级现场且配置指向 buddy-switch → 接管并补录基线（`adopted-legacy`）。
- **状态查询** `readClaudeSettingsStatus()` 增加 `mode`（`missing|buddy-switch|local-proxy|native`）、`desiredActive`、基线信息等。

### 4.2 所有关闭路径（`src/index.ts`、`bin/stop.sh`、`src/proxy/server.ts`、`src/web/console.ts`）

| 关闭路径 | 实现 |
| :--- | :--- |
| 正常退出 / `SIGINT` / `SIGTERM` / `SIGHUP` | `runServe()` 注册信号处理 → `finalize(reason)` 同步调用 `restoreClaudeNativeSettings()` → 关闭 server → 退出（保留 `desired=true`，下次启动自动重新绑定） |
| 未捕获异常 / Promise 拒绝 / `process exit` | `uncaughtException`/`unhandledRejection` → `finalize(code=1)`；`exit` 事件里同步兜底还原 |
| 启动失败（端口占用 `EADDRINUSE` 等） | `server.on('error')`：尚未监听时把刚写入的绑定回滚为原生 |
| `bin/stop.sh`（含 `reset.sh`） | 在原有停止流程的所有出口（未运行 / 正常停止 / 强杀后）追加 `node src/index.ts native-restore --keep-desired --reason "bin/stop.sh"`，输出 `Claude Code settings native check: restored=... skipped=... modeAfter=...`。旧版本进程、`kill -KILL` 也能兜底 |
| `kill -9` / 崩溃 / 任何未走退出钩子的死亡 | `serve` 启动时派生 detached 看门狗：`node src/index.ts __guardian --parent <pid>`（`BUDDY2_NO_GUARDIAN=1` 可关闭）。每 250ms 检查父进程存活；父进程消失且 state 仍记录 `appliedByPid === parentPid` 时调用 `restoreClaudeNativeSettings({expectedPid})` 再退出；记录 `~/.buddy2/guardian.log` |
| Web 控制台「关闭并还原原生 API」按钮（新增） | `POST /api/claude/restore-native`（别名 `/api/claude/restore`）→ 还原 + `desired=false`；控制台绑定状态卡片改为三态（已绑定 Buddy Switch / 指向其他本地代理 / Anthropic 原生 API） |
| CLI | `node src/index.ts native-restore [--keep-desired] [--reason x]`、`claude-status`；`serve` 启动日志打印 `[buddy2] Claude Code reconcile: ...` |

### 4.3 cc-switch 残留清理工具（`src/config/cc-switch.ts`）

- `node src/index.ts cc-switch-check [--db path]`：只读 `sqlite3` 查询 `providers` / `proxy_live_backup` / `proxy_config`，报告含 `127.0.0.1:<网关端口>` 或 `sk-buddy2-*` 令牌的 provider 字段与 live backup。
- `node src/index.ts cc-switch-repair [--apply]`：默认 dry-run；`--apply` 先用 `sqlite3 .backup` 备份到 `~/.cc-switch/backups/db_backup_before_buddy_repair_<ts>.db`，再删除 provider 中的 buddy-switch 残留 env 字段、把 `proxy_live_backup.original_config` 清洗为原生配置（不碰其他 provider）。建议先退出 cc-switch 应用再执行。

### 4.4 文档

- `README.md` 新增「关闭 buddy-switch 后自动回到 Anthropic 原生 API」章节：机制表、备份/归档路径、手动验证步骤、`./bin/verify-native.sh`。
- `doc/architecture.md` 补充 4.3 的还原机制说明。

## 5. 验证

### 5.1 自动化测试（隔离临时 HOME，不触碰真实 `~/.claude`）

命令：`./bin/verify-native.sh`（等价于 `node --test --test-reporter=spec test/claude-lifecycle.test.ts test/cc-switch-repair.test.ts`）
结果：**14/14 通过**，完整输出见 `doc/evidence/test-output-after-fix.txt`；`npm test` 全量 **32/32 通过**。

| # | 场景 | 断言要点 |
| :--- | :--- | :--- |
| 1 | apply 两次/三次 | 基线只记录一次且保持原文；不再新增污染 `.bak.*`；`native-restore` 后与原文件**逐字节一致**；重复 restore 幂等 |
| 2 | SIGTERM 优雅退出 | 日志 `shutdown (signal:SIGTERM): claude settings restored=true`；配置恢复原文；`appliedAt=null`、`desired=true`；3456 端口关闭且配置不再指向它、Claude Code 目标解析为 `https://api.anthropic.com` |
| 3 | SIGINT | 同上 |
| 4 | SIGKILL / 崩溃 | 看门狗自动还原（无需任何退出钩子），`guardian.log` 出现 `restored=true ... modeAfter=native` |
| 5 | 复现旧行为：无看门狗 + SIGKILL | 配置残留 `http://127.0.0.1:<port>`，请求死端口失败（复现 502 根因）；`native-restore` 可恢复为原生 |
| 6 | 异常残留 + 下次启动 | 状态 `desired=false` 但配置仍指向 buddy-switch → `serve` 启动日志 `reconcile: restored-residual`，启动即还原 |
| 7 | 开启→关闭→再开启 | 上次 `desired=true`：下次启动 `reapplied` 自动绑定，再关闭再次还原 |
| 8 | 老版本污染现场（无基线、`.bak.*` 全是 3456/15721） | `serve` 启动 `adopted-legacy`，基线 `synthesized-native-from-contaminated`，退出后 `env={}`，无任何 `ANTHROPIC_*`、无 `127.0.0.1` |
| 9 | 老版本现场但存在干净原生 `.bak` | 基线取 `legacy-backup:settings.json.bak.*`，退出恢复为该快照 |
| 10 | cc-switch 接管了 settings（15721） | restore 跳过不改文件，`desired=false` 让出所有权 |
| 11 | Web API：apply → `/api/state` → `POST /api/claude/restore-native` | 网关运行中配置被还原为原生、`mode=native`/`desiredActive=false`；控制台 HTML 含「关闭并还原原生 API」按钮与调用 |
| 12 | 端口被占用启动失败 | 进程非 0 退出，配置回滚为原生，不留悬空绑定 |
| 13 | cc-switch check | 识别 DeepSeek provider 的 `ANTHROPIC_AUTH_TOKEN` 污染与 live backup 的 `ANTHROPIC_BASE_URL`+令牌污染 |
| 14 | cc-switch repair | dry-run 不改库；`--apply` 先备份，再只清理 buddy 残留字段，其他 provider 原样保留，live backup 变 `{"env":{},...}` |

### 5.2 真实机端到端（见 `doc/evidence/real-machine-verification.txt`）

动手前备份：

- `~/.buddy2/backups/claude-settings.pre-T78-20261231-170122.json`（修复前 `~/.claude/settings.json` 原件）
- `~/.claude/settings.json.bak.pre-T78-20261231-170122`

步骤与结果：

1. `./bin/stop.sh`（旧版本进程残留现场：未运行 + 配置仍指向 3456）→ `Claude Code settings native check: restored=true skipped=- modeAfter=native`；`~/.claude/settings.json` 变为 `{"env": {}, "includeCoAuthoredBy": false}`。
2. `./bin/start.sh` → `[buddy2] Claude Code reconcile: unchanged (mode=native, desired=false)`；`GET /api/state` 中 `claudeSettings.mode = native`。
3. `POST /api/claude/apply` → `mode = buddy-switch, baseUrl = http://127.0.0.1:3456, desiredActive = true`；基线文件记录 `content = {"env": {}, "includeCoAuthoredBy": false}`（`source=current-before-apply`）；旧配置审计备份 `~/.claude/settings.json.bak.1798708253472`。
4. `./bin/stop.sh` → buddy2.log：`[buddy2] shutdown (signal:SIGTERM): claude settings restored=true skipped=- mode=native`；`~/.claude/settings.json` 逐字节还原为 `{"env": {}, "includeCoAuthoredBy": false}`；`curl 127.0.0.1:3456/health` → `curl: (7) connection refused`（端口已关，配置不再指向它）。
5. `node src/index.ts native-restore` → `desired=false`，最终真实机状态：**网关已停止、配置为 Anthropic 原生、`mode=native`、`desiredActive=false`**。

### 5.3 cc-switch 真实库清理

- 清洗前 `cc-switch-check`（`doc/evidence/cc-switch-check.before-repair.json`）：DeepSeek provider 的 `ANTHROPIC_AUTH_TOKEN` 污染、live backup 的 `ANTHROPIC_BASE_URL`+`ANTHROPIC_AUTH_TOKEN` 污染、`clean=false`。
- `node src/index.ts cc-switch-repair --apply`：先备份 `~/.cc-switch/backups/db_backup_before_buddy_repair_20261231091102.db`，清理 provider 1 个 + live backup。
- 清洗后 `cc-switch-check`（`doc/evidence/cc-switch-check.after-repair.json`）：`clean=true`。DeepSeek provider 变为 `{"env":{"ANTHROPIC_BASE_URL":"https://api.deepseek.com/anthropic","ANTHROPIC_MODEL":"deepseek-flash",...}}`（已无 `sk-buddy2-local`）；`proxy_live_backup.original_config` 变为 `{"env":{},"includeCoAuthoredBy":false}`（cc-switch 关闭代理时不会再写回 3456）。

## 6. 遗留提示（需用户留意）

- cc-switch 的 `DeepSeek` provider 令牌 `sk-buddy2-local` 已清除，**若还想通过 cc-switch 使用 DeepSeek，需要在 cc-switch 界面重新填入真实的 DeepSeek API Key**。
- cc-switch 应用当前仍在运行且其本地代理开关为开（`proxy_config.proxy_enabled=1`）；本次已将真实 `~/.claude/settings.json` 保持为原生，若在 cc-switch 里点切换 provider，cc-switch 会按它自己的逻辑重新写 `settings.json`（15721），这属于 cc-switch 的正常接管；此时 buddy-switch 的 `native-restore` 会识别为 `not-owned-by-buddy-switch` 而不会覆盖它。
- 还原后 Claude Code 走 `https://api.anthropic.com` 原生端点，需要本机 Claude Code 自身的 Anthropic 登录态（OAuth 或 shell 里的 `ANTHROPIC_API_KEY`）可用；本次清理移除了被 buddy-switch 清空/覆盖的 `ANTHROPIC_*` 键，不会影响 `~/.claude.json` 中的登录信息。

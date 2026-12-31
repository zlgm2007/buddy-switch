# buddy-switch 技术概要设计文档

## 1. 背景与设计目标

`buddy2` 旨在解决多智能体协作场景下的模型复用与切换痛点：让用户本机已登录的 WorkBuddy / CodeBuddy 模型通道及自定义模型池，能够无缝供给 **Claude Code** 等第三方 Agent CLI 使用，并具备类 `cc-switch` 的可视化切换与分 Agent 用量计量能力。

核心设计原则：
- **零第三方运行时依赖**：基于 Node.js 原生 TypeScript 执行、`node:http`、`fetch` 与 `node:test` 构建，降低部署与维护成本。
- **非侵入式隔离**：仅通过配置 `~/.claude/settings.json` 的 `env` 字段接入本地网关 `127.0.0.1:3456`，不修改系统全局代理或环境变量，不干扰豆包等本机其他智能体。
- **合规通道接入**：通过官方 `@tencent-ai/codebuddy-code` CLI（无头模式与 ACP 授权）及标准 API Key 接入，不逆向提取桌面端私有登录态。

---

## 2. 总体架构

```mermaid
flowchart LR
    CC["Claude Code (~/.claude/settings.json)"] -->|Anthropic /v1/messages| GW["buddy2 本地网关 (127.0.0.1:3456)"]
    OC["其他 OpenAI 客户端"] -->|OpenAI /v1/chat/completions| GW
    WEB["浏览器 (控制台 / & 用量统计 /analytics)"] -->|REST /api/*| GW

    GW -->|"protocol: codebuddy-cli"| CB["官方 codebuddy CLI (-p --output-format stream-json)"]
    GW -->|"protocol: openai"| OAI["OpenAI 兼容上游 (WorkBuddy models.json / 自定义)"]
    GW -->|"protocol: anthropic"| ANT["Anthropic 兼容上游"]

    GW <--> CFG["~/.buddy2/config.json"]
    GW --> LOG["~/.buddy2/usage.jsonl"]
```

---

## 3. 核心模块说明

| 分层 | 模块路径 | 职责 |
| :--- | :--- | :--- |
| **网关与路由** | [src/proxy/server.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/proxy/server.ts) | HTTP 服务入口，提供代理转发、故障转移（429/5xx 自动切换 `fallbackProviderIds`）及控制台 REST API |
| **协议转换器** | [src/proxy/translator.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/proxy/translator.ts) | Anthropic Messages ↔ OpenAI Chat Completions 双向请求/响应/SSE 流式状态机转换 |
| **CLI 无头桥接** | [src/proxy/codebuddy-runner.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/proxy/codebuddy-runner.ts) | 将 Anthropic 请求序列化为 `codebuddy -p` 调用，支持工具调用标签注入与 SSE 输出重建 |
| **Token 估算** | [src/proxy/tokenizer.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/proxy/tokenizer.ts) | 实现 `POST /v1/messages/count_tokens` 兜底估算，保障 Claude Code 上下文预算与压缩逻辑正常 |
| **配置与计量** | [src/config/store.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/config/store.ts) | 管理 `~/.buddy2/config.json`、源同步清理（`syncProvidersBySource`）及 `~/.buddy2/usage.jsonl` 多维聚合（`readAnalytics`） |
| **模型发现** | [src/config/workbuddy.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/config/workbuddy.ts)<br>[src/config/codebuddy-cli.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/config/codebuddy-cli.ts) | 解析 WorkBuddy `models.json`；解析 `codebuddy --help` 与 `~/.codebuddy/local_storage/*.info` 发现内置模型及倍率信息 |
| **安装与鉴权** | [src/config/codebuddy-auth.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/config/codebuddy-auth.ts) | 检测 CLI 安装与本机凭据有效期、执行 `npm install -g @tencent-ai/codebuddy-code`、通过 `codebuddy --acp` 发起浏览器授权 |
| **Claude 适配** | [src/claude/settings.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/claude/settings.ts) | 备份并更新 `~/.claude/settings.json` 中的 `ANTHROPIC_*` 环境变量 |
| **Web 界面** | [src/web/console.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/web/console.ts)<br>[src/web/analytics.ts](file:///Users/zhouliang/Desktop/work/buddy2/src/web/analytics.ts) | 自包含模型切换控制台（`/`）与按 Agent × 模型 维度的用量统计页（`/analytics`） |

---

## 4. 关键技术设计

### 4.1 请求转发与协议转换流程

```mermaid
sequenceDiagram
    participant CC as Claude Code
    participant GW as buddy2 网关 (127.0.0.1:3456)
    participant CB as codebuddy CLI
    participant OAI as OpenAI / Anthropic 上游

    CC->>GW: POST /v1/messages (Anthropic 格式)
    GW->>GW: 读取最新 config.json (activeProviderId)
    alt protocol == "codebuddy-cli"
        GW->>CB: spawn codebuddy -p --output-format stream-json --tools ""
        CB-->>GW: 流式 JSON 事件
        GW-->>CC: 转换为 Anthropic SSE (含 tool_use 解析)
    else protocol == "openai"
        GW->>GW: 剥离 thinking 块并转换 tool_use/tool_result
        GW->>OAI: POST /v1/chat/completions
        OAI-->>GW: OpenAI SSE 流
        GW-->>CC: 状态机映射为 Anthropic SSE 流
    else 429 / 5xx 异常
        GW->>GW: 按 fallbackProviderIds 自动故障转移
    end
    GW->>GW: 异步写入 ~/.buddy2/usage.jsonl
```

1. **Anthropic → OpenAI 转换**：
   - 自动剥离历史消息中的 `thinking` / `redacted_thinking` 块，避免 OpenAI 兼容上游返回 `400 Bad Request`。
   - 将 `assistant` 的 `tool_use` 与 `user` 的 `tool_result` 规范化为 OpenAI `tool_calls` 与紧随其后的 `role: "tool"` 消息序列。
   - SSE 流式转换维护 `content_block_index` 状态机，将 OpenAI 增量文本与分片 JSON 参数映射为标准的 `message_start` → `content_block_start` → `content_block_delta` → `content_block_stop` → `message_delta` → `message_stop` 事件流。
2. **CodeBuddy CLI 无头桥接（`codebuddy-cli`）**：
   - 通过 `--tools ""` 禁用 CLI 内置工具执行，确保工具控制权留在 Claude Code 本地。
   - 当请求包含 `tools` 定义时，在 Prompt 中注入 `<buddy2_tool_call>` 协议约束，并将模型输出的标签解析回 Anthropic `tool_use` 块。
   - 子进程启动前清理 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量（可通过 `BUDDY2_KEEP_PROXY=1` 保留），避免国内直连出现代理隧道 500 错误。

### 4.2 安装检测、ACP 授权与模型门控

```mermaid
flowchart TD
    START["打开 Web 控制台 /"] --> CHK["checkCodebuddyStatus() 检测 CLI 与凭据"]
    CHK --> INS{"已安装 codebuddy?"}
    INS -->|否| BTN_INS["展示一键安装卡片 (npm i -g @tencent-ai/codebuddy-code)"]
    BTN_INS --> CHK
    INS -->|是| AUTH{"已授权登录?"}
    AUTH -->|否| GATE["隐藏 codebuddy-cli 模型，展示授权引导"]
    GATE --> ACP["发起 codebuddy --acp 浏览器授权或终端 /login"]
    ACP --> CHK
    AUTH -->|是| UNLOCK["自动同步并解锁全部 WorkBuddy 内置模型"]
```

- 状态检测链路：`codebuddy --version`（安装检测）→ `CODEBUDDY_AUTH_TOKEN` / `CODEBUDDY_API_KEY` 或 `~/.workbuddy/auth/workbuddy-desktop.info` 有效期校验（登录检测）。
- 未安装或未登录时，`/api/state` 自动过滤 `protocol === 'codebuddy-cli'` 模型，Web 控制台展示对应引导卡片；通过 `codebuddy --acp` JSON-RPC 握手提取授权链接并轮询状态，授权成功后自动同步并解锁全部内置模型。

### 4.3 热切换、源同步与 Claude Code 绑定
- 每次代理请求均从 `~/.buddy2/config.json` 读取最新 `activeProviderId`，切换模型无需重启网关进程。
- `syncProvidersBySource()` 在同步 WorkBuddy `models.json` 时会清理已被源配置删除的条目，同时保留用户在 Web 控制台或 CLI 手动添加的模型。
- `applyClaudeSettings()` 首次写入前把用户原始 `~/.claude/settings.json` 记录为原生基线（`~/.buddy2/claude-native-baseline.json`，只记录一次），随后覆盖 `ANTHROPIC_MODEL` 及 `OPUS` / `SONNET` / `HAIKU` 槽位标签（注入 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`），使 Claude Code `/model` 与 `/status` 清晰标识当前使用的 `buddy2` 模型。
- **配置生命周期（T-78）**：`~/.buddy2/claude-state.json` 记录 `desired / appliedAt / appliedByPid`。`serve` 的 `SIGINT/SIGTERM/SIGHUP/uncaughtException/exit` 控制器与 `bin/stop.sh` 兜底都会调用 `restoreClaudeNativeSettings()` 还原原生配置；`serve` 启动时派生 detached 看门狗 `__guardian --parent <pid>`，在进程被 `kill -9` 或崩溃后 250ms 内还原；启动时 `reconcileClaudeOnStartup()` 处理异常残留（`desired=false` 但配置仍指向本地网关 → 还原）；Web 控制台「关闭并还原原生 API」`POST /api/claude/restore-native` 立即还原并取消自动绑定。CC Switch 数据库中被污染的 provider / live backup 可通过 `buddy2 cc-switch-check` / `cc-switch-repair --apply` 检查与清理。详见 [root-cause-502-restore-native.md](root-cause-502-restore-native.md)。

### 4.4 用量计量与安全边界
- 每次请求结束后异步追加记录至 `~/.buddy2/usage.jsonl`（包含 `timestamp`、`agent`、`providerId`、`model`、`inputTokens`、`outputTokens`、`status`）。
- `readAnalytics()` 按 `agent`、`model` 及 `agent × model` 交叉维度实时聚合统计，供 `/analytics` 页面展示。
- `/api/state` 返回给前端的模型列表强制剥离 `apiKey` 明文（仅返回 `hasApiKey` 布尔值），凭据文件校验过程不输出任何令牌内容。

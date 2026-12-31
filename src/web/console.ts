export function renderConsoleHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Buddy Switch — 模型网关与切换控制台</title>
  <style>
    :root {
      --bg: #0b0f17;
      --panel: #131a26;
      --panel-hover: #192232;
      --border: #253045;
      --text: #e6edf7;
      --muted: #8b9bb4;
      --accent: #3b82f6;
      --accent-hover: #2563eb;
      --green: #10b981;
      --green-bg: rgba(16, 185, 129, 0.14);
      --amber: #f59e0b;
      --amber-bg: rgba(245, 158, 11, 0.14);
      --purple: #8b5cf6;
      --purple-bg: rgba(139, 92, 246, 0.14);
      --radius: 12px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .container { max-width: 1200px; margin: 0 auto; padding: 24px 20px 60px; }
    header {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 16px; margin-bottom: 24px;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .logo {
      width: 38px; height: 38px; border-radius: 10px;
      background: linear-gradient(135deg, #3b82f6, #8b5cf6);
      display: grid; place-items: center; font-weight: 700; font-size: 18px; color: #fff;
    }
    h1 { margin: 0; font-size: 20px; font-weight: 600; }
    .subtitle { margin: 0; font-size: 13px; color: var(--muted); }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; }
    button {
      cursor: pointer; border: 1px solid var(--border); background: var(--panel);
      color: var(--text); padding: 8px 14px; border-radius: 8px; font-size: 13px; font-weight: 500;
      transition: all 0.15s ease;
    }
    button:hover { background: var(--panel-hover); border-color: #3a4a68; }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    button.primary:hover { background: var(--accent-hover); }
    button.success { background: var(--green); border-color: var(--green); color: #052e16; font-weight: 600; }
    button.small { padding: 5px 10px; font-size: 12px; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }

    .grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
      gap: 14px; margin-bottom: 24px;
    }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius);
      padding: 16px;
    }
    .card-label { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
    .card-value { font-size: 18px; font-weight: 600; word-break: break-all; }
    .card-meta { font-size: 12px; color: var(--muted); margin-top: 8px; }
    .badge {
      display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px;
      border-radius: 999px; font-size: 11px; font-weight: 600;
    }
    .badge.green { background: var(--green-bg); color: var(--green); }
    .badge.amber { background: var(--amber-bg); color: var(--amber); }
    .badge.purple { background: var(--purple-bg); color: var(--purple); }
    .badge.gray { background: rgba(139, 155, 180, 0.14); color: var(--muted); }

    .toolbar {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 12px; margin-bottom: 14px;
    }
    .tabs { display: flex; gap: 8px; flex-wrap: wrap; }
    .tab.active { background: var(--accent); border-color: var(--accent); color: #fff; }
    input[type="text"], input[type="password"], select {
      background: var(--panel); border: 1px solid var(--border); color: var(--text);
      padding: 8px 12px; border-radius: 8px; font-size: 13px; outline: none;
    }
    input:focus, select:focus { border-color: var(--accent); }
    .search-input { min-width: 240px; }

    .models-grid {
      display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
      gap: 12px; margin-bottom: 28px;
    }
    .model-card {
      background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius);
      padding: 14px; display: flex; flex-direction: column; justify-content: space-between; gap: 12px;
      transition: border-color 0.15s ease;
    }
    .model-card.is-active { border-color: var(--green); box-shadow: 0 0 0 1px rgba(16, 185, 129, 0.35); }
    .model-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
    .model-title { font-weight: 600; font-size: 14px; }
    .model-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--muted); }
    .model-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .model-actions { display: flex; gap: 8px; flex-wrap: wrap; }

    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-weight: 500; font-size: 12px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }

    .toast {
      position: fixed; bottom: 20px; right: 20px; background: #1e293b; color: #fff;
      border: 1px solid var(--border); padding: 10px 16px; border-radius: 10px;
      font-size: 13px; box-shadow: 0 10px 30px rgba(0,0,0,0.4); opacity: 0;
      pointer-events: none; transition: opacity 0.2s ease; z-index: 50;
    }
    .toast.show { opacity: 1; }

    dialog {
      background: var(--panel); color: var(--text); border: 1px solid var(--border);
      border-radius: var(--radius); padding: 20px; width: min(460px, 92vw);
    }
    dialog::backdrop { background: rgba(0, 0, 0, 0.65); }
    .form-row { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
    .form-row label { font-size: 12px; color: var(--muted); }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">
        <div class="logo">B2</div>
        <div>
          <h1>Buddy Switch</h1>
          <p class="subtitle">WorkBuddy / CodeBuddy 模型池统一网关 &amp; Claude Code 一键切换</p>
        </div>
      </div>
      <div class="actions">
        <a href="/analytics" style="text-decoration:none; border:1px solid var(--border); background:var(--panel); color:var(--text); padding:8px 14px; border-radius:8px; font-size:13px; font-weight:500;">用量统计</a>
        <button id="btn-import" onclick="importModels()">同步 WorkBuddy 模型</button>
        <button onclick="openAddModal()">+ 添加自定义模型</button>
        <button id="btn-apply-claude" class="primary" onclick="applyToClaude()">应用到 Claude Code</button>
        <button id="btn-restore-claude" onclick="restoreClaudeNative()">关闭并还原原生 API</button>
      </div>
    </header>

    <section class="grid">
      <div class="card">
        <div class="card-label">当前主模型 (Primary)</div>
        <div class="card-value" id="active-primary">-</div>
        <div class="card-meta" id="active-primary-meta">-</div>
      </div>
      <div class="card">
        <div class="card-label">后台轻量模型 (Haiku 槽位)</div>
        <div class="card-value" id="active-haiku">-</div>
        <div class="card-meta">用于 Claude Code 摘要、压缩与后台任务</div>
      </div>
      <div class="card">
        <div class="card-label">Claude Code 绑定状态</div>
        <div class="card-value" id="claude-status">-</div>
        <div class="card-meta" id="claude-meta">-</div>
      </div>
      <div class="card">
        <div class="card-label">累计调用统计</div>
        <div class="card-value" id="usage-total">0 次请求</div>
        <div class="card-meta" id="usage-tokens">输入 0 / 输出 0 tokens</div>
      </div>
    </section>

    <section id="codebuddy-gate" class="card" style="margin-bottom: 20px; display: none;"></section>

    <section>
      <div class="toolbar">
        <div class="tabs">
          <button class="tab active" data-filter="all" onclick="setFilter('all', this)">全部模型</button>
          <button class="tab" data-filter="codebuddy-cli" onclick="setFilter('codebuddy-cli', this)">WorkBuddy / CodeBuddy 内置</button>
          <button class="tab" data-filter="custom" onclick="setFilter('custom', this)">自定义 API 模型</button>
        </div>
        <input type="text" id="search" class="search-input" placeholder="搜索模型名称或 ID..." oninput="renderModels()" />
      </div>
      <div id="models-grid" class="models-grid"></div>
    </section>
  </div>

  <dialog id="add-dialog">
    <h3 style="margin-top: 0;">添加自定义模型</h3>
    <form method="dialog" onsubmit="submitProvider(event)">
      <div class="form-row">
        <label>Provider ID (唯一标识，如 deepseek-chat)</label>
        <input type="text" id="f-id" required placeholder="my-deepseek" />
      </div>
      <div class="form-row">
        <label>协议类型</label>
        <select id="f-protocol">
          <option value="openai">OpenAI 兼容 (/v1/chat/completions)</option>
          <option value="anthropic">Anthropic 兼容 (/v1/messages)</option>
        </select>
      </div>
      <div class="form-row">
        <label>接口地址 (URL)</label>
        <input type="text" id="f-url" required placeholder="https://api.deepseek.com/v1" />
      </div>
      <div class="form-row">
        <label>API Key</label>
        <input type="password" id="f-key" placeholder="sk-..." />
      </div>
      <div class="form-row">
        <label>模型 ID</label>
        <input type="text" id="f-model" required placeholder="deepseek-chat" />
      </div>
      <div style="display: flex; justify-content: flex-end; gap: 10px; margin-top: 16px;">
        <button type="button" onclick="document.getElementById('add-dialog').close()">取消</button>
        <button type="submit" class="primary">保存并添加</button>
      </div>
    </form>
  </dialog>

  <div id="toast" class="toast"></div>

  <script>
    let state = null;
    let currentFilter = 'all';

    function esc(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function showToast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.classList.add('show');
      setTimeout(() => el.classList.remove('show'), 2600);
    }

    function setFilter(filter, btn) {
      currentFilter = filter;
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      btn.classList.add('active');
      renderModels();
    }

    let loginPollTimer = null;

    function renderCodebuddyGate() {
      const gate = document.getElementById('codebuddy-gate');
      const cb = state.codebuddyStatus;
      if (!cb) { gate.style.display = 'none'; return; }
      gate.style.display = 'block';

      if (!cb.installed) {
        gate.style.borderColor = 'var(--amber)';
        gate.innerHTML = \`
          <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px;">
            <div>
              <div style="font-weight:600; font-size:15px;">1. 未检测到 WorkBuddy / CodeBuddy CLI</div>
              <div class="card-meta" style="margin-top:4px;">需要安装官方 <code>@tencent-ai/codebuddy-code</code> 后才能登录并显示 WorkBuddy 内置模型列表。</div>
            </div>
            <div class="actions">
              <button id="btn-cb-install" class="primary" onclick="installCodebuddy()">一键安装 CodeBuddy CLI</button>
              <button onclick="recheckCodebuddy()">重新检测</button>
            </div>
          </div>
          <div class="mono" style="margin-top:10px; color:var(--muted);">或手动在终端执行：npm install -g @tencent-ai/codebuddy-code</div>
        \`;
        return;
      }

      if (!cb.authenticated) {
        gate.style.borderColor = 'var(--amber)';
        gate.innerHTML = \`
          <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px;">
            <div>
              <div style="font-weight:600; font-size:15px;">2. 已安装 CodeBuddy CLI (\${esc(cb.version)})，但尚未授权登录</div>
              <div class="card-meta" style="margin-top:4px;">\${esc(cb.detail)}。完成授权登录后将自动解锁全部 WorkBuddy 内置模型。</div>
            </div>
            <div class="actions">
              <select id="cb-login-method">
                <option value="internal">微信 / 中国站 (internal)</option>
                <option value="external">Google / GitHub / 国际站 (external)</option>
                <option value="iOA">iOA</option>
                <option value="selfhosted">企业域名 (selfhosted)</option>
              </select>
              <button id="btn-cb-login" class="primary" onclick="startCodebuddyLogin()">发起浏览器授权登录</button>
              <button onclick="recheckCodebuddy()">重新检测</button>
            </div>
          </div>
          <div id="cb-login-box" style="margin-top:10px; font-size:13px; color:var(--muted);">
            也可以在终端运行 <code>codebuddy</code> 后输入 <code>/login</code> 完成授权，再点击「重新检测」。
          </div>
        \`;
        return;
      }

      gate.style.borderColor = 'var(--border)';
      gate.innerHTML = \`
        <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px;">
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
            <span class="badge green">WorkBuddy / CodeBuddy 已就绪</span>
            <span style="font-size:13px;">版本 \${esc(cb.version)} · \${esc(cb.methodLabel)}</span>
          </div>
          <button class="small" onclick="recheckCodebuddy()">重新检测状态</button>
        </div>
      \`;
    }

    async function installCodebuddy() {
      const btn = document.getElementById('btn-cb-install');
      btn.disabled = true;
      btn.textContent = '正在安装...';
      try {
        const res = await fetch('/api/codebuddy/install', { method: 'POST' });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          showToast('安装失败：' + (data.error || '请尝试手动运行 npm i -g @tencent-ai/codebuddy-code'));
        } else {
          showToast('CodeBuddy CLI 安装成功，请继续登录授权');
        }
        await loadState();
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '一键安装 CodeBuddy CLI'; }
      }
    }

    async function recheckCodebuddy() {
      const res = await fetch('/api/codebuddy/recheck', { method: 'POST' });
      const data = await res.json();
      if (data.codebuddyStatus?.authenticated) {
        showToast('授权有效，已自动同步模型列表');
      } else {
        showToast(data.codebuddyStatus?.detail || '仍未检测到有效授权');
      }
      await loadState();
    }

    async function startCodebuddyLogin() {
      const methodId = document.getElementById('cb-login-method').value;
      const btn = document.getElementById('btn-cb-login');
      const box = document.getElementById('cb-login-box');
      btn.disabled = true;
      btn.textContent = '正在启动授权...';
      if (loginPollTimer) clearInterval(loginPollTimer);

      const res = await fetch('/api/codebuddy/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ methodId }),
      });
      const session = await res.json();
      if (session.authenticated) {
        showToast('已登录，正在刷新模型列表');
        await loadState();
        return;
      }
      if (session.status === 'failed') {
        box.innerHTML = \`<span style="color:var(--amber);">\${esc(session.error)}</span>\`;
        btn.disabled = false;
        btn.textContent = '发起浏览器授权登录';
        return;
      }

      const poll = async () => {
        const r = await fetch(\`/api/codebuddy/login/\${encodeURIComponent(session.id)}\`);
        const s = await r.json();
        if (s.loginUrl) {
          box.innerHTML = \`请在浏览器打开授权链接：<a href="\${esc(s.loginUrl)}" target="_blank" style="color:var(--accent); word-break:break-all;">\${esc(s.loginUrl)}</a>\`;
        } else if (s.status === 'waiting') {
          box.textContent = '正在等待 codebuddy --acp 返回授权链接，请在浏览器完成登录后稍候...';
        }
        if (s.status === 'authenticated') {
          clearInterval(loginPollTimer);
          showToast('登录成功！已解锁全部 WorkBuddy 模型');
          await loadState();
        } else if (s.status === 'failed') {
          clearInterval(loginPollTimer);
          box.innerHTML = \`<span style="color:var(--amber);">\${esc(s.error)}</span>\`;
          btn.disabled = false;
          btn.textContent = '发起浏览器授权登录';
        }
      };

      await poll();
      loginPollTimer = setInterval(poll, 2000);
    }

    async function loadState() {
      const res = await fetch('/api/state');
      state = await res.json();
      renderSummary();
      renderModels();
    }

    function renderSummary() {
      renderCodebuddyGate();
      const active = state.providers.find(p => p.id === state.activeProviderId);
      const haiku = state.providers.find(p => p.id === state.activeHaikuProviderId) || active;
      document.getElementById('active-primary').textContent = active ? active.id : '(未选择)';
      document.getElementById('active-primary-meta').textContent = active
        ? \`协议: \${active.protocol} · 模型: \${active.model}\`
        : '请在下方选择一个模型';

      document.getElementById('active-haiku').textContent = haiku ? haiku.id : '(跟随主模型)';

      const cs = state.claudeSettings;
      const statusEl = document.getElementById('claude-status');
      if (cs.mode === 'buddy-switch') {
        statusEl.innerHTML = '<span class="badge green">已绑定 Buddy Switch</span>';
      } else if (cs.mode === 'local-proxy') {
        statusEl.innerHTML = '<span class="badge amber">指向其他本地代理</span>';
      } else if (cs.mode === 'missing') {
        statusEl.innerHTML = '<span class="badge gray">无配置文件</span>';
      } else {
        statusEl.innerHTML = '<span class="badge green">Anthropic 原生 API</span>';
      }
      if (cs.mode === 'buddy-switch') {
        document.getElementById('claude-meta').textContent = \`当前 Claude 模型标签: \${cs.model || '-'} · 网关退出时自动还原原生\`;
      } else if (cs.mode === 'local-proxy') {
        document.getElementById('claude-meta').textContent = \`当前 Base URL: \${cs.baseUrl || '-'}（非 buddy-switch，未改动）\`;
      } else {
        document.getElementById('claude-meta').textContent = \`当前 Base URL: \${cs.baseUrl || '官方默认 (api.anthropic.com)'}\`;
      }

      const u = state.usage;
      document.getElementById('usage-total').textContent = \`\${u.totalRequests} 次请求\`;
      document.getElementById('usage-tokens').textContent =
        \`输入 \${u.totalInputTokens} / 输出 \${u.totalOutputTokens} tokens\`;
    }

    function renderModels() {
      const q = document.getElementById('search').value.trim().toLowerCase();
      const list = state.providers.filter(p => {
        if (currentFilter === 'codebuddy-cli' && p.protocol !== 'codebuddy-cli') return false;
        if (currentFilter === 'custom' && p.protocol === 'codebuddy-cli') return false;
        if (!q) return true;
        return (
          p.id.toLowerCase().includes(q) ||
          p.name.toLowerCase().includes(q) ||
          p.model.toLowerCase().includes(q)
        );
      });

      const grid = document.getElementById('models-grid');
      if (list.length === 0) {
        grid.innerHTML = '<div class="card" style="grid-column: 1 / -1; color: var(--muted);">没有匹配的模型，可点击右上角“同步 WorkBuddy 模型”或“添加自定义模型”。</div>';
        return;
      }

      grid.innerHTML = list.map(p => {
        const isPrimary = p.id === state.activeProviderId;
        const isHaiku = p.id === state.activeHaikuProviderId;
        return \`
          <div class="model-card \${isPrimary ? 'is-active' : ''}">
            <div>
              <div class="model-head">
                <div>
                  <div class="model-title">\${esc(p.name)}</div>
                  <div class="model-id">\${esc(p.id)} · \${esc(p.model)}</div>
                </div>
                \${isPrimary ? '<span class="badge green">当前主模型</span>' : ''}
                \${!isPrimary && isHaiku ? '<span class="badge purple">后台模型</span>' : ''}
              </div>
              <div class="model-tags">
                <span class="badge gray">\${esc(p.protocol)}</span>
                \${p.creditsLabel ? \`<span class="badge amber">\${esc(p.creditsLabel)}</span>\` : ''}
                \${p.source ? \`<span class="badge gray">\${esc(p.source)}</span>\` : ''}
              </div>
            </div>
            <div class="model-actions">
              <button class="small \${isPrimary ? 'success' : 'primary'}" onclick="switchModel('\${esc(p.id)}', true)">
                \${isPrimary ? '重新应用到 Claude' : '切换并应用到 Claude'}
              </button>
              <button class="small" onclick="setHaiku('\${esc(p.id)}')">
                \${isHaiku ? '已设为后台模型' : '设为后台模型'}
              </button>
            </div>
          </div>
        \`;
      }).join('');
    }

    async function switchModel(providerId, alsoApplyClaude) {
      const res = await fetch('/api/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId }),
      });
      if (!res.ok) return showToast('切换失败');
      if (alsoApplyClaude) {
        await fetch('/api/claude/apply', { method: 'POST' });
        showToast(\`已切换到 \${providerId} 并写入 Claude Code 配置\`);
      } else {
        showToast(\`已切换到 \${providerId}\`);
      }
      await loadState();
    }

    async function setHaiku(haikuProviderId) {
      const res = await fetch('/api/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: state.activeProviderId || haikuProviderId, haikuProviderId }),
      });
      if (!res.ok) return showToast('设置失败');
      showToast(\`已设置后台模型为 \${haikuProviderId}\`);
      await loadState();
    }

    async function applyToClaude() {
      const res = await fetch('/api/claude/apply', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) return showToast(data.error || '应用失败');
      showToast('已应用到 ~/.claude/settings.json（退出 buddy-switch 时会自动还原为 Anthropic 原生）');
      await loadState();
    }

    async function restoreClaudeNative() {
      const res = await fetch('/api/claude/restore-native', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) return showToast(data.error || '还原失败');
      showToast(
        data.restored
          ? '已断开 buddy-switch 并还原为 Anthropic 原生 API（不再自动绑定）'
          : '当前 Claude Code 配置未指向 buddy-switch，无需还原'
      );
      await loadState();
    }

    async function importModels() {
      const btn = document.getElementById('btn-import');
      btn.disabled = true;
      btn.textContent = '同步中...';
      try {
        const res = await fetch('/api/import', { method: 'POST' });
        const data = await res.json();
        showToast(\`同步完成：新增 \${data.added} 个，更新 \${data.updated} 个，移除 \${data.removed || 0} 个\`);
        await loadState();
      } finally {
        btn.disabled = false;
        btn.textContent = '同步 WorkBuddy 模型';
      }
    }

    function openAddModal() {
      document.getElementById('add-dialog').showModal();
    }

    async function submitProvider(e) {
      e.preventDefault();
      const body = {
        id: document.getElementById('f-id').value.trim(),
        protocol: document.getElementById('f-protocol').value,
        url: document.getElementById('f-url').value.trim(),
        apiKey: document.getElementById('f-key').value.trim(),
        model: document.getElementById('f-model').value.trim(),
      };
      const res = await fetch('/api/providers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) return showToast('添加失败');
      document.getElementById('add-dialog').close();
      showToast(\`已添加模型 \${body.id}\`);
      await loadState();
    }

    loadState();
  </script>
</body>
</html>`;
}

export function renderAnalyticsHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Buddy Switch — 智能体与模型用量统计</title>
  <style>
    :root {
      --bg: #0b0f17;
      --panel: #131a26;
      --panel-hover: #192232;
      --border: #253045;
      --text: #e6edf7;
      --muted: #8b9bb4;
      --accent: #3b82f6;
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
    .nav { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .nav a, button {
      text-decoration: none; cursor: pointer; border: 1px solid var(--border); background: var(--panel);
      color: var(--text); padding: 8px 14px; border-radius: 8px; font-size: 13px; font-weight: 500;
      transition: all 0.15s ease;
    }
    .nav a:hover, button:hover { background: var(--panel-hover); border-color: #3a4a68; }
    .nav a.active { background: var(--accent); border-color: var(--accent); color: #fff; }

    .grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 14px; margin-bottom: 24px;
    }
    .two-col {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
      gap: 14px; margin-bottom: 24px;
    }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: var(--radius);
      padding: 16px; margin-bottom: 18px;
    }
    .two-col .card, .grid .card { margin-bottom: 0; }
    .card-label { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
    .card-value { font-size: 22px; font-weight: 700; }
    .section-head {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
      gap: 12px; margin-bottom: 12px;
    }
    .section-title { font-size: 15px; font-weight: 600; }
    .filters { display: flex; gap: 8px; flex-wrap: wrap; }
    input, select {
      background: var(--bg); border: 1px solid var(--border); color: var(--text);
      padding: 7px 12px; border-radius: 8px; font-size: 13px; outline: none;
    }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-weight: 500; font-size: 12px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .badge {
      display: inline-flex; align-items: center; padding: 2px 8px;
      border-radius: 999px; font-size: 11px; font-weight: 600;
    }
    .badge.green { background: var(--green-bg); color: var(--green); }
    .badge.purple { background: var(--purple-bg); color: var(--purple); }
    .badge.amber { background: var(--amber-bg); color: var(--amber); }
    .bar-wrap { width: 110px; height: 7px; background: #1d2638; border-radius: 999px; overflow: hidden; display: inline-block; vertical-align: middle; }
    .bar-fill { height: 100%; background: linear-gradient(90deg, #3b82f6, #10b981); border-radius: 999px; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">
        <div class="logo">B2</div>
        <div>
          <h1>智能体与模型用量统计</h1>
          <p class="subtitle">按 Agent × 模型 统计请求量、输入 Tokens 与输出 Tokens</p>
        </div>
      </div>
      <div class="nav">
        <a href="/">模型控制台</a>
        <a href="/analytics" class="active">用量统计</a>
        <button onclick="loadAnalytics()">刷新数据</button>
      </div>
    </header>

    <section class="grid">
      <div class="card">
        <div class="card-label">总请求量</div>
        <div class="card-value" id="tot-req">0</div>
      </div>
      <div class="card">
        <div class="card-label">总输入 Tokens</div>
        <div class="card-value" id="tot-in">0</div>
      </div>
      <div class="card">
        <div class="card-label">总输出 Tokens</div>
        <div class="card-value" id="tot-out">0</div>
      </div>
      <div class="card">
        <div class="card-label">累计总 Tokens</div>
        <div class="card-value" id="tot-all">0</div>
      </div>
    </section>

    <section class="card">
      <div class="section-head">
        <div class="section-title">智能体 × 模型 用量明细</div>
        <div class="filters">
          <select id="filter-agent" onchange="renderPairTable()">
            <option value="">全部智能体</option>
          </select>
          <input type="text" id="filter-model" placeholder="筛选模型或 Provider..." oninput="renderPairTable()" />
        </div>
      </div>
      <div style="overflow-x: auto;">
        <table>
          <thead>
            <tr>
              <th>智能体 (Agent)</th>
              <th>模型 (Model)</th>
              <th>Provider ID</th>
              <th class="num">请求量</th>
              <th class="num">输入 Tokens</th>
              <th class="num">输出 Tokens</th>
              <th class="num">总 Tokens</th>
              <th>Token 占比</th>
              <th>最近调用</th>
            </tr>
          </thead>
          <tbody id="pair-tbody">
            <tr><td colspan="9" style="color:var(--muted);">暂无数据</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="two-col">
      <div class="card">
        <div class="section-head">
          <div class="section-title">按智能体汇总</div>
        </div>
        <table>
          <thead>
            <tr>
              <th>智能体</th>
              <th class="num">请求量</th>
              <th class="num">输入 Tokens</th>
              <th class="num">输出 Tokens</th>
              <th class="num">使用模型数</th>
            </tr>
          </thead>
          <tbody id="agent-tbody"></tbody>
        </table>
      </div>

      <div class="card">
        <div class="section-head">
          <div class="section-title">按模型汇总</div>
        </div>
        <table>
          <thead>
            <tr>
              <th>模型</th>
              <th class="num">请求量</th>
              <th class="num">输入 Tokens</th>
              <th class="num">输出 Tokens</th>
              <th class="num">接入 Agent 数</th>
            </tr>
          </thead>
          <tbody id="model-tbody"></tbody>
        </table>
      </div>
    </section>

    <section class="card" style="margin-top: 18px;">
      <div class="section-head">
        <div class="section-title">最近请求记录 <span style="font-size:12px; color:var(--muted); font-weight:400;">（最多显示 3,000 条）</span></div>
        <div class="filters">
          <select id="page-size" onchange="changePageSize()">
            <option value="20" selected>20 条/页</option>
            <option value="50">50 条/页</option>
            <option value="100">100 条/页</option>
          </select>
          <button onclick="loadAnalytics()">刷新</button>
        </div>
      </div>
      <div style="overflow-x: auto;">
        <table>
          <thead>
            <tr>
              <th>时间</th>
              <th>来源 Agent</th>
              <th>Provider ID</th>
              <th>模型</th>
              <th class="num">输入 Tokens</th>
              <th class="num">输出 Tokens</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody id="recent-tbody">
            <tr><td colspan="7" style="color:var(--muted);">暂无调用记录</td></tr>
          </tbody>
        </table>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-top:12px; font-size:13px; color:var(--muted);">
        <span id="page-info">第 1 / 1 页（共 0 条）</span>
        <div style="display:flex; gap:8px;">
          <button id="btn-prev" onclick="goPage(-1)">上一页</button>
          <button id="btn-next" onclick="goPage(1)">下一页</button>
        </div>
      </div>
    </section>
  </div>

  <script>
    let report = null;
    let currentPage = 1;
    let currentPageSize = 20;

    function esc(s) {
      return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function fmt(n) {
      return Number(n || 0).toLocaleString('en-US');
    }

    async function loadAnalytics() {
      const res = await fetch(\`/api/analytics?page=\${currentPage}&pageSize=\${currentPageSize}\`);
      report = await res.json();
      if (report.recentPagination) {
        currentPage = report.recentPagination.page;
      }

      document.getElementById('tot-req').textContent = fmt(report.totalRequests);
      document.getElementById('tot-in').textContent = fmt(report.totalInputTokens);
      document.getElementById('tot-out').textContent = fmt(report.totalOutputTokens);
      document.getElementById('tot-all').textContent = fmt(report.totalTokens);

      const sel = document.getElementById('filter-agent');
      const prev = sel.value;
      sel.innerHTML = '<option value="">全部智能体</option>' +
        report.byAgent.map(a => \`<option value="\${esc(a.agent)}">\${esc(a.agent)}</option>\`).join('');
      sel.value = prev;

      renderPairTable();
      renderSummaryTables();
      renderRecentTable();
    }

    function renderPairTable() {
      const agentFilter = document.getElementById('filter-agent').value;
      const modelQ = document.getElementById('filter-model').value.trim().toLowerCase();
      const rows = (report?.byAgentModel || []).filter(r => {
        if (agentFilter && r.agent !== agentFilter) return false;
        if (modelQ && !r.model.toLowerCase().includes(modelQ) && !r.providerId.toLowerCase().includes(modelQ)) return false;
        return true;
      });

      const tbody = document.getElementById('pair-tbody');
      if (rows.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" style="color:var(--muted);">暂无匹配的调用统计</td></tr>';
        return;
      }

      const maxTokens = report.totalTokens || 1;
      tbody.innerHTML = rows.map(r => {
        const pct = Math.min(100, Math.round((r.totalTokens / maxTokens) * 100));
        return \`
          <tr>
            <td><span class="badge purple">\${esc(r.agent)}</span></td>
            <td class="mono">\${esc(r.model)}</td>
            <td class="mono" style="color:var(--muted);">\${esc(r.providerId)}</td>
            <td class="num mono">\${fmt(r.requests)}</td>
            <td class="num mono">\${fmt(r.inputTokens)}</td>
            <td class="num mono">\${fmt(r.outputTokens)}</td>
            <td class="num mono" style="font-weight:600;">\${fmt(r.totalTokens)}</td>
            <td>
              <span class="bar-wrap"><span class="bar-fill" style="width:\${pct}%"></span></span>
              <span class="mono" style="margin-left:6px; color:var(--muted);">\${pct}%</span>
            </td>
            <td class="mono" style="color:var(--muted);">\${r.lastUsedAt ? esc(new Date(r.lastUsedAt).toLocaleString()) : '-'}</td>
          </tr>
        \`;
      }).join('');
    }

    function renderSummaryTables() {
      const aBody = document.getElementById('agent-tbody');
      aBody.innerHTML = (report.byAgent || []).length === 0
        ? '<tr><td colspan="5" style="color:var(--muted);">暂无数据</td></tr>'
        : report.byAgent.map(a => \`
          <tr>
            <td><span class="badge purple">\${esc(a.agent)}</span></td>
            <td class="num mono">\${fmt(a.requests)}</td>
            <td class="num mono">\${fmt(a.inputTokens)}</td>
            <td class="num mono">\${fmt(a.outputTokens)}</td>
            <td class="num mono">\${a.models.length}</td>
          </tr>
        \`).join('');

      const mBody = document.getElementById('model-tbody');
      mBody.innerHTML = (report.byModel || []).length === 0
        ? '<tr><td colspan="5" style="color:var(--muted);">暂无数据</td></tr>'
        : report.byModel.map(m => \`
          <tr>
            <td class="mono">\${esc(m.model)}</td>
            <td class="num mono">\${fmt(m.requests)}</td>
            <td class="num mono">\${fmt(m.inputTokens)}</td>
            <td class="num mono">\${fmt(m.outputTokens)}</td>
            <td class="num mono">\${m.agents.length}</td>
          </tr>
        \`).join('');
    }

    function changePageSize() {
      currentPageSize = Number(document.getElementById('page-size').value) || 20;
      currentPage = 1;
      loadAnalytics();
    }

    function goPage(delta) {
      const totalPages = report?.recentPagination?.totalPages || 1;
      const next = currentPage + delta;
      if (next < 1 || next > totalPages) return;
      currentPage = next;
      loadAnalytics();
    }

    function renderRecentTable() {
      const tbody = document.getElementById('recent-tbody');
      const recent = report?.recent || [];
      const pg = report?.recentPagination || { page: 1, pageSize: 20, totalItems: 0, totalPages: 1 };

      document.getElementById('page-info').textContent =
        \`第 \${pg.page} / \${pg.totalPages} 页（共 \${fmt(pg.totalItems)} 条）\`;
      document.getElementById('btn-prev').disabled = pg.page <= 1;
      document.getElementById('btn-next').disabled = pg.page >= pg.totalPages;
      if (recent.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="color:var(--muted);">暂无调用记录</td></tr>';
        return;
      }
      tbody.innerHTML = recent.map(r => \`
        <tr>
          <td class="mono">\${esc(new Date(r.timestamp).toLocaleString())}</td>
          <td><span class="badge purple">\${esc(r.agent)}</span></td>
          <td class="mono" style="color:var(--muted);">\${esc(r.providerId)}</td>
          <td class="mono">\${esc(r.model)}</td>
          <td class="num mono">\${fmt(r.inputTokens)}</td>
          <td class="num mono">\${fmt(r.outputTokens)}</td>
          <td><span class="badge \${r.status === 200 ? 'green' : 'amber'}">\${r.status}</span></td>
        </tr>
      \`).join('');
    }

    loadAnalytics();
  </script>
</body>
</html>`;
}

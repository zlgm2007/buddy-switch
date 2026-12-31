import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readAnalytics } from '../src/config/store.ts';
import { renderAnalyticsHtml } from '../src/web/analytics.ts';

test('readAnalytics aggregates requests and tokens by agent and model', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy2-analytics-'));
  const logFile = path.join(tmpDir, 'usage.jsonl');
  const records = [
    {
      timestamp: '2026-12-31T06:00:00.000Z',
      agent: 'claude-code',
      providerId: 'cb-hy4',
      model: 'hy4',
      inputTokens: 100,
      outputTokens: 50,
      status: 200,
    },
    {
      timestamp: '2026-12-31T06:01:00.000Z',
      agent: 'claude-code',
      providerId: 'cb-hy4',
      model: 'hy4',
      inputTokens: 200,
      outputTokens: 100,
      status: 200,
    },
    {
      timestamp: '2026-12-31T06:02:00.000Z',
      agent: 'codex',
      providerId: 'cb-deepseek-v4.1-flash',
      model: 'deepseek-v4.1-flash',
      inputTokens: 80,
      outputTokens: 20,
      status: 200,
    },
  ];
  fs.writeFileSync(logFile, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

  const report = readAnalytics(10, logFile);
  assert.equal(report.totalRequests, 3);
  assert.equal(report.totalInputTokens, 380);
  assert.equal(report.totalOutputTokens, 170);
  assert.equal(report.totalTokens, 550);
  assert.equal(report.byAgent.length, 2);
  assert.equal(report.byModel.length, 2);
  assert.equal(report.byAgentModel.length, 2);
  assert.equal(report.byAgentModel[0].agent, 'claude-code');
  assert.equal(report.byAgentModel[0].requests, 2);
  assert.equal(report.byAgentModel[0].totalTokens, 450);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('renderAnalyticsHtml renders analytics page with /api/analytics hook', () => {
  const html = renderAnalyticsHtml();
  assert.match(html, /智能体与模型用量统计/);
  assert.match(html, /\/api\/analytics/);
  assert.match(html, /20 条\/页/);
  assert.match(html, /50 条\/页/);
  assert.match(html, /100 条\/页/);
});

test('readAnalytics paginates recent logs and caps at 3000 records', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy2-cap-'));
  const logFile = path.join(tmpDir, 'usage.jsonl');
  const lines: string[] = [];
  for (let i = 1; i <= 3050; i++) {
    lines.push(
      JSON.stringify({
        timestamp: `2026-12-31T06:00:${String(i % 60).padStart(2, '0')}.000Z`,
        agent: 'claude-code',
        providerId: 'cb-hy4',
        model: `m-${i}`,
        inputTokens: 10,
        outputTokens: 5,
        status: 200,
      }),
    );
  }
  fs.writeFileSync(logFile, lines.join('\n') + '\n', 'utf8');

  const p1 = readAnalytics(20, logFile, 1);
  assert.equal(p1.totalRequests, 3050);
  assert.equal(p1.recentPagination.totalItems, 3000);
  assert.equal(p1.recentPagination.totalPages, 150);
  assert.equal(p1.recent.length, 20);
  assert.equal(p1.recent[0].model, 'm-3050');

  const p2 = readAnalytics(50, logFile, 2);
  assert.equal(p2.recent.length, 50);
  assert.equal(p2.recent[0].model, 'm-3000');

  const pLast = readAnalytics(100, logFile, 30);
  assert.equal(pLast.recent.length, 100);
  assert.equal(pLast.recent[99].model, 'm-51');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

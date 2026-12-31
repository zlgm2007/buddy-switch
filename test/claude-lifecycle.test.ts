import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const INDEX = path.join(ROOT, 'src', 'index.ts');
const LOCAL_TOKEN = 'sk-buddy2-test-token';

const NATIVE_SETTINGS = {
  env: { ANTHROPIC_API_KEY: 'sk-ant-user-own-key' },
  includeCoAuthoredBy: false,
  model: 'opus',
};
const NATIVE_RAW = JSON.stringify(NATIVE_SETTINGS, null, 2) + '\n';

function settingsPath(home: string): string {
  return path.join(home, '.claude', 'settings.json');
}
function stateDir(home: string): string {
  return path.join(home, '.buddy2');
}

function readSettings(home: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(settingsPath(home), 'utf8'));
}
function writeSettings(home: string, value: unknown): void {
  fs.mkdirSync(path.dirname(settingsPath(home)), { recursive: true });
  fs.writeFileSync(settingsPath(home), JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function envFor(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, ...extra };
  for (const key of Object.keys(env)) {
    if (key.startsWith('BUDDY2_') && !(key in extra)) delete env[key];
  }
  return env;
}

async function setupHome(options: { settings?: unknown; raw?: string; port?: number } = {}): Promise<{ home: string; port: number }> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy2-t78-'));
  const port = options.port ?? (await getFreePort());
  fs.mkdirSync(path.join(home, '.buddy2'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.buddy2', 'config.json'),
    JSON.stringify(
      {
        port,
        host: '127.0.0.1',
        localToken: LOCAL_TOKEN,
        activeProviderId: 'cb-test-model',
        activeHaikuProviderId: null,
        fallbackProviderIds: [],
        providers: [
          {
            id: 'cb-test-model',
            name: 'Test Model',
            protocol: 'codebuddy-cli',
            url: 'cli://codebuddy',
            apiKey: '',
            model: 'test-model',
            command: 'codebuddy',
            source: 'codebuddy-cli',
          },
        ],
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  if (options.raw !== undefined) {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(settingsPath(home), options.raw, 'utf8');
  } else if (options.settings !== undefined) {
    writeSettings(home, options.settings);
  }
  return { home, port };
}

function runCli(home: string, args: string[], extraEnv: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [INDEX, ...args], {
    env: envFor(home, extraEnv),
    encoding: 'utf8',
    timeout: 20000,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

async function waitFor(predicate: () => boolean, timeoutMs: number, message: () => string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(message());
}

interface ServeHandle {
  child: ChildProcess;
  logs: () => string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

const activeChildren = new Set<ChildProcess>();
afterEach(async () => {
  // Safety net: never let a failing assertion leak a gateway child process.
  for (const child of activeChildren) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }
  activeChildren.clear();
  await new Promise((r) => setTimeout(r, 100));
});

async function startServe(home: string, extraEnv: Record<string, string> = {}): Promise<ServeHandle> {
  const child = spawn(process.execPath, [INDEX, 'serve'], {
    env: envFor(home, extraEnv),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  activeChildren.add(child);
  let logs = '';
  child.stdout?.on('data', (d: Buffer) => (logs += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (logs += d.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  await waitFor(() => logs.includes('listening'), 10000, () => `serve did not start in time:\n${logs}`);
  return { child, logs: () => logs, exited };
}

async function stopServe(handle: ServeHandle, signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  if (handle.child.exitCode === null && handle.child.signalCode === null) {
    handle.child.kill(signal);
  }
  const result = await Promise.race([
    handle.exited,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
  ]);
  if (result === null) {
    handle.child.kill('SIGKILL');
    await handle.exited;
  }
  activeChildren.delete(handle.child);
}

function assertNativeAnthropic(home: string, port: number): void {
  const raw = fs.readFileSync(settingsPath(home), 'utf8');
  const parsed = JSON.parse(raw) as Record<string, any>;
  const env = (parsed.env ?? {}) as Record<string, unknown>;
  assert.equal(env.ANTHROPIC_BASE_URL, undefined, 'ANTHROPIC_BASE_URL must be removed');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined, 'ANTHROPIC_AUTH_TOKEN must be removed');
  assert.equal(env.ANTHROPIC_MODEL, undefined, 'ANTHROPIC_MODEL override must be removed');
  assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, undefined);
  assert.equal(env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS, undefined);
  assert.ok(!raw.includes(`127.0.0.1`), 'no loopback proxy address may remain');
  assert.ok(!raw.includes('localhost'), 'no localhost proxy address may remain');
  assert.ok(!raw.includes(`:${port}`), 'no dead gateway port may remain');
  assert.ok(!raw.includes(LOCAL_TOKEN), 'no local gateway token may remain');
}

/** What Claude Code would use as ANTHROPIC_BASE_URL: env override, else Anthropic official API. */
function resolveClaudeTarget(home: string): string {
  const env = (readSettings(home).env ?? {}) as Record<string, string>;
  const custom = typeof env.ANTHROPIC_BASE_URL === 'string' ? env.ANTHROPIC_BASE_URL.trim() : '';
  return custom || 'https://api.anthropic.com';
}

// ---------------------------------------------------------------------------

test('claude-apply captures one clean baseline and repeated applies never overwrite it; native-restore returns the exact original', async () => {
  const { home, port } = await setupHome({ raw: NATIVE_RAW });

  const first = runCli(home, ['claude-apply']);
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.match(first.stdout, /Updated Claude Code settings/);
  assert.match(first.stdout, /Native baseline \(current-before-apply\)/);

  let applied = readSettings(home);
  assert.equal(applied.env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${port}`);
  assert.equal(applied.env.ANTHROPIC_AUTH_TOKEN, LOCAL_TOKEN);
  assert.equal(applied.env.ANTHROPIC_MODEL, 'cb-test-model');
  const backupsAfterFirst = fs.readdirSync(path.join(home, '.claude')).filter((n) => n.startsWith('settings.json.bak.'));
  assert.equal(backupsAfterFirst.length, 1);

  const baselinePath = path.join(stateDir(home), 'claude-native-baseline.json');
  const baseline1 = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  assert.equal(baseline1.content, NATIVE_RAW);
  assert.equal(baseline1.source, 'current-before-apply');

  // second + third apply must not create polluted .bak.* nor touch the baseline
  const second = runCli(home, ['claude-apply']);
  assert.equal(second.status, 0, second.stderr);
  runCli(home, ['claude-apply']);
  const backupsAfterRepeat = fs.readdirSync(path.join(home, '.claude')).filter((n) => n.startsWith('settings.json.bak.'));
  assert.equal(backupsAfterRepeat.length, 1, 'repeated apply must not spam polluted backups');
  const baseline2 = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  assert.equal(baseline2.content, NATIVE_RAW, 'baseline must stay clean after re-apply');
  assert.equal(baseline2.savedAt, baseline1.savedAt);

  const restored = runCli(home, ['native-restore']);
  assert.equal(restored.status, 0, restored.stderr);
  const result = JSON.parse(restored.stdout);
  assert.equal(result.restored, true);
  assert.equal(result.modeBefore, 'buddy-switch');
  assert.equal(result.modeAfter, 'native');
  assert.equal(result.targetSource, 'current-before-apply');
  assert.equal(result.desired, false);
  assert.ok(result.backupPath && fs.existsSync(result.backupPath), 'polluted config archived before restore');
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW, 'restored file is byte-identical to original');
  assertNativeAnthropic(home, port);

  // idempotent: second restore does nothing
  const again = runCli(home, ['native-restore']);
  const againResult = JSON.parse(again.stdout);
  assert.equal(againResult.restored, false);
  assert.equal(againResult.skipped, 'not-owned-by-buddy-switch');
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);
});

test('SIGTERM graceful exit restores native Anthropic settings (and the closed port is no longer referenced)', async () => {
  const { home, port } = await setupHome({ raw: NATIVE_RAW });
  assert.equal(runCli(home, ['claude-apply']).status, 0);

  const serve = await startServe(home);
  assert.equal(readSettings(home).env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${port}`);

  // while running, the gateway really answers
  const health = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(health.status, 200);

  await stopServe(serve, 'SIGTERM');
  assert.match(serve.logs(), /shutdown \(signal:SIGTERM\): claude settings restored=true/);
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);
  assertNativeAnthropic(home, port);

  const state = JSON.parse(fs.readFileSync(path.join(stateDir(home), 'claude-state.json'), 'utf8'));
  assert.equal(state.appliedAt, null);
  assert.equal(state.desired, true, 'graceful stop keeps the intent so the next start re-applies');
  assert.match(String(state.lastRestoreResult), /^restored:/);

  // the port is closed now, and Claude Code no longer targets it
  assert.equal(resolveClaudeTarget(home), 'https://api.anthropic.com');
  await assert.rejects(fetch(`http://127.0.0.1:${port}/v1/messages`, { method: 'POST', body: '{}' }));
});

test('SIGINT graceful exit restores native Anthropic settings', async () => {
  const { home, port } = await setupHome({ raw: NATIVE_RAW });
  assert.equal(runCli(home, ['claude-apply']).status, 0);
  const serve = await startServe(home);
  await stopServe(serve, 'SIGINT');
  assert.match(serve.logs(), /shutdown \(signal:SIGINT\): claude settings restored=true/);
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);
  assertNativeAnthropic(home, port);
});

test('SIGKILL / crash: detached guardian watchdog restores native settings automatically', async () => {
  const { home, port } = await setupHome({ raw: NATIVE_RAW });
  assert.equal(runCli(home, ['claude-apply']).status, 0);
  const serve = await startServe(home);
  await stopServe(serve, 'SIGKILL');
  // the gateway code never ran any shutdown hook on SIGKILL — only the guardian can fix this
  await waitFor(
    () => {
      try {
        const env = readSettings(home).env ?? {};
        return env.ANTHROPIC_BASE_URL === undefined;
      } catch {
        return false;
      }
    },
    10000,
    () => `guardian did not restore settings; logs:\n${serve.logs()}\nsettings:\n${fs.readFileSync(settingsPath(home), 'utf8')}`,
  );
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);
  assertNativeAnthropic(home, port);
  const guardianLog = fs.readFileSync(path.join(stateDir(home), 'guardian.log'), 'utf8');
  assert.match(guardianLog, /restored=true/);
  assert.match(guardianLog, /modeAfter=native/);
});

test('hard kill without guardian leaves a residual pointing at the dead port (repro), and native-restore recovers it', async () => {
  const { home, port } = await setupHome({ raw: NATIVE_RAW });
  assert.equal(runCli(home, ['claude-apply']).status, 0);
  const serve = await startServe(home, { BUDDY2_NO_GUARDIAN: '1' });
  await stopServe(serve, 'SIGKILL');

  // residual config (what old buddy-switch always left behind after stop/kill)
  const residue = readSettings(home);
  assert.equal(residue.env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${port}`);
  assert.equal(resolveClaudeTarget(home), `http://127.0.0.1:${port}`);
  await assert.rejects(
    fetch(`http://127.0.0.1:${port}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"model":"x","messages":[]}' }),
    'requests to the stopped local gateway fail (the source of the 502 loop)',
  );

  // recovery command
  const restored = runCli(home, ['native-restore']);
  const result = JSON.parse(restored.stdout);
  assert.equal(result.restored, true);
  assert.equal(result.modeAfter, 'native');
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);
  assertNativeAnthropic(home, port);
  assert.equal(resolveClaudeTarget(home), 'https://api.anthropic.com');
});

test('startup residual recovery: desired=false + settings still pointing at buddy-switch -> serve restores native on boot', async () => {
  const { home, port } = await setupHome({ raw: NATIVE_RAW });
  assert.equal(runCli(home, ['claude-apply']).status, 0);
  const serve1 = await startServe(home, { BUDDY2_NO_GUARDIAN: '1' });
  await stopServe(serve1, 'SIGKILL');
  assert.equal(readSettings(home).env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${port}`, 'residual exists');

  // simulate "user does not want buddy-switch anymore" with a leftover polluted config
  const statePath = path.join(stateDir(home), 'claude-state.json');
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  state.desired = false;
  state.appliedAt = null;
  state.appliedByPid = null;
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');

  const serve2 = await startServe(home);
  assert.match(serve2.logs(), /Claude Code reconcile: restored-residual/);
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);
  assertNativeAnthropic(home, port);
  await stopServe(serve2, 'SIGTERM');
});

test('start/stop/start cycle: previously enabled binding is re-applied on start and restored again on stop', async () => {
  const { home, port } = await setupHome({ raw: NATIVE_RAW });
  assert.equal(runCli(home, ['claude-apply']).status, 0);

  const serve1 = await startServe(home);
  assert.match(serve1.logs(), /Claude Code reconcile: reapplied/);
  await stopServe(serve1, 'SIGTERM');
  assertNativeAnthropic(home, port);

  const serve2 = await startServe(home);
  assert.match(serve2.logs(), /Claude Code reconcile: reapplied/);
  assert.equal(readSettings(home).env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${port}`);
  await stopServe(serve2, 'SIGTERM');
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);
});

test('legacy polluted install (no baseline, all .bak polluted): serve adopts, synthesis strips all buddy env, exit restores native', async () => {
  const polluted = {
    env: {
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_AUTH_TOKEN: LOCAL_TOKEN,
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:3456',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'cb-deepseek-v4.1-flash',
      ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'deepseek-flash',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'cb-deepseek-v4.1-flash',
      ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: 'deepseek-flash',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'cb-deepseek-v4.1-flash',
      ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'deepseek-flash',
      ANTHROPIC_MODEL: 'cb-deepseek-v4.1-flash',
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
    },
    includeCoAuthoredBy: false,
  };
  const ccSwitchProxy = {
    env: {
      ANTHROPIC_API_KEY: 'PROXY_MANAGED',
      ANTHROPIC_AUTH_TOKEN: 'PROXY_MANAGED',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5',
    },
    includeCoAuthoredBy: false,
  };
  const { home, port } = await setupHome({ settings: polluted });
  assert.notEqual(port, 3456);

  // legacy junk backups: polluted buddy backups + cc-switch proxy backup (none is plain native)
  fs.writeFileSync(path.join(home, '.claude', 'settings.json.bak.1700000000000'), JSON.stringify(polluted, null, 2) + '\n');
  fs.writeFileSync(path.join(home, '.claude', 'settings.json.bak.1700000000001'), JSON.stringify(ccSwitchProxy, null, 2) + '\n');

  const serve = await startServe(home);
  assert.match(serve.logs(), /Claude Code reconcile: adopted-legacy/);

  const baseline = JSON.parse(fs.readFileSync(path.join(stateDir(home), 'claude-native-baseline.json'), 'utf8'));
  assert.equal(baseline.source, 'synthesized-native-from-contaminated');
  assert.ok(!baseline.content.includes('ANTHROPIC_'));
  assert.ok(!baseline.content.includes('127.0.0.1'));

  await stopServe(serve, 'SIGTERM');
  assertNativeAnthropic(home, port);
  const restored = readSettings(home);
  assert.equal(restored.includeCoAuthoredBy, false);
  assert.deepEqual(restored.env, {});
});

test('legacy polluted install with one clean native .bak prefers that exact snapshot as baseline', async () => {
  const polluted = { env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:3456', ANTHROPIC_AUTH_TOKEN: LOCAL_TOKEN } };
  const nativeOld = { env: {}, includeCoAuthoredBy: false, model: 'sonnet' };
  const { home, port } = await setupHome({ settings: polluted });
  fs.writeFileSync(path.join(home, '.claude', 'settings.json.bak.1600000000000'), JSON.stringify(nativeOld, null, 2) + '\n');
  fs.writeFileSync(path.join(home, '.claude', 'settings.json.bak.1700000000000'), JSON.stringify(polluted, null, 2) + '\n');

  const serve = await startServe(home);
  const baseline = JSON.parse(fs.readFileSync(path.join(stateDir(home), 'claude-native-baseline.json'), 'utf8'));
  assert.equal(baseline.source, 'legacy-backup:settings.json.bak.1600000000000');
  assert.deepEqual(JSON.parse(baseline.content), nativeOld);
  await stopServe(serve, 'SIGTERM');
  assert.deepEqual(readSettings(home), nativeOld);
  assertNativeAnthropic(home, port);
});

test('restore never clobbers a config that cc-switch / another tool owns', async () => {
  const { home } = await setupHome({ raw: NATIVE_RAW });
  assert.equal(runCli(home, ['claude-apply']).status, 0);

  const ccSwitchLive = {
    env: {
      ANTHROPIC_API_KEY: 'PROXY_MANAGED',
      ANTHROPIC_AUTH_TOKEN: 'PROXY_MANAGED',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721',
    },
    includeCoAuthoredBy: false,
  };
  writeSettings(home, ccSwitchLive);
  const before = fs.readFileSync(settingsPath(home), 'utf8');

  const res = JSON.parse(runCli(home, ['native-restore']).stdout);
  assert.equal(res.restored, false);
  assert.equal(res.skipped, 'not-owned-by-buddy-switch');
  assert.equal(res.modeBefore, 'local-proxy');
  assert.equal(res.desired, false, 'yields ownership when another tool took over');
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), before, 'file untouched');
});

test('Web console: apply -> /api/state buddy-switch -> POST /api/claude/restore-native restores native while gateway keeps running', async () => {
  const { home, port } = await setupHome({ raw: NATIVE_RAW });
  const serve = await startServe(home);

  const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  assert.match(html, /关闭并还原原生 API/);
  assert.match(html, /restoreClaudeNative\(\)/);
  assert.match(html, /\/api\/claude\/restore-native/);

  const applyRes = await fetch(`http://127.0.0.1:${port}/api/claude/apply`, { method: 'POST' });
  const applyJson = (await applyRes.json()) as Record<string, any>;
  assert.equal(applyJson.ok, true);
  assert.equal(applyJson.claudeSettings.mode, 'buddy-switch');
  assert.equal(readSettings(home).env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${port}`);

  const before = (await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()) as Record<string, any>;
  assert.equal(before.claudeSettings.mode, 'buddy-switch');
  assert.equal(before.claudeSettings.desiredActive, true);

  const restoreRes = await fetch(`http://127.0.0.1:${port}/api/claude/restore-native`, { method: 'POST' });
  const restoreJson = (await restoreRes.json()) as Record<string, any>;
  assert.equal(restoreJson.ok, true);
  assert.equal(restoreJson.restored, true);
  assert.equal(restoreJson.modeAfter, 'native');
  assert.equal(restoreJson.claudeSettings.mode, 'native');
  assert.equal(restoreJson.claudeSettings.desiredActive, false);
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);
  assertNativeAnthropic(home, port);

  // graceful shutdown afterwards must keep the native config and not re-apply on next start
  await stopServe(serve, 'SIGTERM');
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);

  const serve2 = await startServe(home);
  assert.match(serve2.logs(), /Claude Code reconcile: unchanged/);
  assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);
  await stopServe(serve2, 'SIGTERM');
});

test('gateway fails to listen (port busy): reverted to native instead of leaving a dangling binding', async () => {
  const { home, port } = await setupHome({ raw: NATIVE_RAW });
  assert.equal(runCli(home, ['claude-apply']).status, 0);

  const blocker = net.createServer();
  await new Promise<void>((resolve) => blocker.listen(port, '127.0.0.1', () => resolve()));
  try {
    const res = runCli(home, ['serve']);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /server error|EADDRINUSE/);
    assert.equal(fs.readFileSync(settingsPath(home), 'utf8'), NATIVE_RAW);
    assertNativeAnthropic(home, port);
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
});

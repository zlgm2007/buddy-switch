import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Buddy2Config } from '../types.ts';
import { BUDDY2_DIR, loadConfig, resolveProvider } from '../config/store.ts';

export const CLAUDE_DIR = path.join(os.homedir(), '.claude');
export const CLAUDE_SETTINGS_PATH = path.join(CLAUDE_DIR, 'settings.json');

/** Copies of the configs buddy-switch replaced when restoring (for audit / manual rollback). */
export const CLAUDE_BACKUP_DIR = path.join(BUDDY2_DIR, 'claude-backups');
/** One-time snapshot of the user's own (non buddy-switch) ~/.claude/settings.json. */
export const CLAUDE_BASELINE_PATH = path.join(BUDDY2_DIR, 'claude-native-baseline.json');
/** Lifecycle state: whether the user wants buddy-switch applied, and who applied it. */
export const CLAUDE_STATE_PATH = path.join(BUDDY2_DIR, 'claude-state.json');

export type ClaudeConfigMode = 'missing' | 'buddy-switch' | 'local-proxy' | 'native';

export interface ClaudeSettingsStatus {
  exists: boolean;
  settingsPath: string;
  baseUrl: string | null;
  model: string | null;
  haikuModel: string | null;
  isPointingToBuddy2: boolean;
  /** missing | buddy-switch | local-proxy(其他本地代理，如 cc-switch 15721) | native(无本地代理) */
  mode: ClaudeConfigMode;
  desiredActive: boolean;
  appliedAt: string | null;
  appliedByPid: number | null;
  baselineAvailable: boolean;
  baselineSource: string | null;
  baselineSavedAt: string | null;
  lastRestoredAt: string | null;
  lastRestoreReason: string | null;
}

interface NativeBaseline {
  version: 1;
  savedAt: string;
  settingsPath: string;
  /** Whether ~/.claude/settings.json existed before buddy-switch touched it. */
  existed: boolean;
  /** Raw JSON text of the user's own config (null when the file did not exist). */
  content: string | null;
  /** current-before-apply | legacy-backup:<file> | synthesized-native-from-contaminated | no-preexisting-settings */
  source: string;
}

interface ClaudeLifecycleState {
  version: 1;
  /** true = the user wants Claude Code bound to buddy-switch (kept across stop/start). */
  desired: boolean;
  appliedAt: string | null;
  appliedByPid: number | null;
  lastRestoredAt: string | null;
  lastRestoreReason: string | null;
  lastRestoreMode: ClaudeConfigMode | null;
  lastRestoreResult: string | null;
}

export interface ApplyResult {
  settingsPath: string;
  backupPath: string | null;
  baselinePath: string;
  baselineSource: string;
  baselineExisted: boolean;
}

export interface RestoreOptions {
  reason?: string;
  /** true/false forces desired state; undefined keeps it (used by graceful exit / stop.sh). */
  desired?: boolean;
  /** Guardian only: restore only if the recorded owner pid still matches. */
  expectedPid?: number;
}

export interface RestoreResult {
  restored: boolean;
  skipped: string | null;
  reason: string;
  settingsPath: string;
  modeBefore: ClaudeConfigMode;
  modeAfter: ClaudeConfigMode;
  targetSource: string | null;
  backupPath: string | null;
  desired: boolean;
}

// ---------------------------------------------------------------------------
// low level helpers
// ---------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getEnv(settings: JsonObject): JsonObject {
  return isObject(settings.env) ? (settings.env as JsonObject) : {};
}

function envString(settings: JsonObject, key: string): string {
  const v = getEnv(settings)[key];
  return typeof v === 'string' ? v.trim() : '';
}

function parseUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    return new URL(value.trim());
  } catch {
    return null;
  }
}

function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0';
}

function atomicWriteFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function withTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

function readSettingsSnapshot(): { raw: string; json: JsonObject } | null {
  if (!fs.existsSync(CLAUDE_SETTINGS_PATH)) return null;
  const raw = fs.readFileSync(CLAUDE_SETTINGS_PATH, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  if (!isObject(parsed)) throw new Error(`${CLAUDE_SETTINGS_PATH} 不是 JSON 对象`);
  return { raw, json: parsed };
}

function tryReadSettingsSnapshot(): { raw: string; json: JsonObject } | null {
  try {
    return readSettingsSnapshot();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// classification
// ---------------------------------------------------------------------------

/** True when the settings point at buddy-switch's local gateway (port or local token). */
export function pointsToBuddySwitch(settings: JsonObject, config: Buddy2Config): boolean {
  const env = getEnv(settings);
  const normalized = envString(settings, 'ANTHROPIC_BASE_URL').replace(/\/+$/, '');
  if (normalized && normalized === `http://${config.host}:${config.port}`) return true;
  const u = parseUrl(env.ANTHROPIC_BASE_URL);
  if (u && isLoopbackHostname(u.hostname)) {
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    if (port === config.port) return true;
  }
  const token = typeof env.ANTHROPIC_AUTH_TOKEN === 'string' ? env.ANTHROPIC_AUTH_TOKEN : '';
  if (config.localToken && token === config.localToken) return true;
  return false;
}

/** True when the settings point at any loopback proxy (buddy-switch, cc-switch 15721, ...). */
export function pointsToLocalProxy(settings: JsonObject, config: Buddy2Config): boolean {
  if (pointsToBuddySwitch(settings, config)) return true;
  const u = parseUrl(envString(settings, 'ANTHROPIC_BASE_URL'));
  return Boolean(u && isLoopbackHostname(u.hostname));
}

/** Native Anthropic endpoint: no base URL at all, or an official api.anthropic.com URL. */
export function isPlainNative(settings: JsonObject, config: Buddy2Config): boolean {
  if (pointsToLocalProxy(settings, config)) return false;
  const base = envString(settings, 'ANTHROPIC_BASE_URL');
  if (!base) return true;
  const u = parseUrl(base);
  if (!u) return false;
  return /(^|\.)anthropic\.com$/i.test(u.hostname);
}

export function classifyClaudeSettings(settings: JsonObject | null, config: Buddy2Config): ClaudeConfigMode {
  if (!settings) return 'missing';
  if (pointsToBuddySwitch(settings, config)) return 'buddy-switch';
  if (pointsToLocalProxy(settings, config)) return 'local-proxy';
  return 'native';
}

/** Remove every env key buddy-switch injects (ANTHROPIC_* and the beta flag) from a settings object. */
export function stripBuddyOverrides(settings: JsonObject): JsonObject {
  const next: JsonObject = { ...settings };
  if (isObject(next.env)) {
    const env: JsonObject = { ...(next.env as JsonObject) };
    for (const key of Object.keys(env)) {
      if (key.startsWith('ANTHROPIC_')) delete env[key];
      else if (key === 'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS') delete env[key];
    }
    next.env = env;
  }
  return next;
}

// ---------------------------------------------------------------------------
// baseline + lifecycle state
// ---------------------------------------------------------------------------

function readBaseline(): NativeBaseline | null {
  try {
    if (!fs.existsSync(CLAUDE_BASELINE_PATH)) return null;
    const parsed = JSON.parse(fs.readFileSync(CLAUDE_BASELINE_PATH, 'utf8')) as Partial<NativeBaseline>;
    if (!isObject(parsed) || typeof parsed.content === 'undefined') return null;
    return parsed as NativeBaseline;
  } catch {
    return null;
  }
}

function writeBaseline(baseline: NativeBaseline): void {
  atomicWriteFile(CLAUDE_BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n');
}

function defaultState(): ClaudeLifecycleState {
  return {
    version: 1,
    desired: false,
    appliedAt: null,
    appliedByPid: null,
    lastRestoredAt: null,
    lastRestoreReason: null,
    lastRestoreMode: null,
    lastRestoreResult: null,
  };
}

function readState(): ClaudeLifecycleState {
  try {
    if (!fs.existsSync(CLAUDE_STATE_PATH)) return defaultState();
    const parsed = JSON.parse(fs.readFileSync(CLAUDE_STATE_PATH, 'utf8')) as Partial<ClaudeLifecycleState>;
    return { ...defaultState(), ...parsed };
  } catch {
    return defaultState();
  }
}

function writeState(state: ClaudeLifecycleState): void {
  atomicWriteFile(CLAUDE_STATE_PATH, JSON.stringify(state, null, 2) + '\n');
}

function claudeStateFileExists(): boolean {
  return fs.existsSync(CLAUDE_STATE_PATH);
}

/**
 * Find the newest legacy backup (settings.json.bak.*) that is plain native Anthropic,
 * i.e. a snapshot taken before buddy-switch ever touched the file.
 */
function findCleanLegacyBackup(config: Buddy2Config): { file: string; raw: string } | null {
  let entries: string[];
  try {
    entries = fs.readdirSync(CLAUDE_DIR);
  } catch {
    return null;
  }
  const candidates = entries
    .filter((name) => name.startsWith('settings.json.bak'))
    .map((name) => {
      const file = path.join(CLAUDE_DIR, name);
      try {
        return { file, mtime: fs.statSync(file).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((v): v is { file: string; mtime: number } => Boolean(v))
    .sort((a, b) => b.mtime - a.mtime);

  for (const { file } of candidates) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!isObject(parsed)) continue;
      if (isPlainNative(parsed, config)) return { file, raw };
    } catch {
      // ignore unreadable / non-JSON backups
    }
  }
  return null;
}

/**
 * Capture the user's own baseline exactly once. Re-applying buddy-switch never overwrites
 * an existing baseline, so repeated applies can no longer destroy the clean snapshot.
 */
function ensureBaseline(config: Buddy2Config): NativeBaseline {
  const existing = readBaseline();
  if (existing) return existing;

  const current = tryReadSettingsSnapshot();
  let baseline: NativeBaseline;

  if (current && !pointsToLocalProxy(current.json, config)) {
    baseline = {
      version: 1,
      savedAt: '',
      settingsPath: CLAUDE_SETTINGS_PATH,
      existed: true,
      content: current.raw,
      source: 'current-before-apply',
    };
  } else {
    const legacy = findCleanLegacyBackup(config);
    if (legacy) {
      baseline = {
        version: 1,
        savedAt: '',
        settingsPath: CLAUDE_SETTINGS_PATH,
        existed: true,
        content: withTrailingNewline(legacy.raw),
        source: `legacy-backup:${path.basename(legacy.file)}`,
      };
    } else if (current) {
      // Legacy polluted state (older buddy-switch versions never kept a clean snapshot):
      // strip every buddy-injected override to rebuild a native Anthropic config.
      const native = stripBuddyOverrides(current.json);
      baseline = {
        version: 1,
        savedAt: '',
        settingsPath: CLAUDE_SETTINGS_PATH,
        existed: true,
        content: JSON.stringify(native, null, 2) + '\n',
        source: 'synthesized-native-from-contaminated',
      };
    } else {
      baseline = {
        version: 1,
        savedAt: '',
        settingsPath: CLAUDE_SETTINGS_PATH,
        existed: false,
        content: null,
        source: 'no-preexisting-settings',
      };
    }
  }
  baseline.savedAt = new Date().toISOString();
  writeBaseline(baseline);
  return baseline;
}

// ---------------------------------------------------------------------------
// apply / restore / status
// ---------------------------------------------------------------------------

export function applyClaudeSettings(config: Buddy2Config): ApplyResult {
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });

  const current = readSettingsSnapshot();
  let backupPath: string | null = null;

  // Audit copy of a config we are about to replace — only when it is not already ours,
  // so repeated applies no longer spam ~/.claude with polluted settings.json.bak.* files.
  if (current && !pointsToBuddySwitch(current.json, config)) {
    backupPath = `${CLAUDE_SETTINGS_PATH}.bak.${Date.now()}`;
    fs.writeFileSync(backupPath, current.raw, 'utf8');
  }

  const baseline = ensureBaseline(config);

  const base: JsonObject = current ? current.json : {};
  const active = resolveProvider(config, config.activeProviderId);
  const haiku = resolveProvider(config, config.activeHaikuProviderId) ?? active;

  const existingEnv = getEnv(base);
  const primaryLabel = active?.id ?? 'buddy2-default';
  const haikuLabel = haiku?.id ?? primaryLabel;

  const nextEnv: JsonObject = {
    ...existingEnv,
    ANTHROPIC_BASE_URL: `http://${config.host}:${config.port}`,
    ANTHROPIC_AUTH_TOKEN: config.localToken || 'sk-buddy2-local',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: primaryLabel,
    ANTHROPIC_DEFAULT_OPUS_MODEL: primaryLabel,
    ANTHROPIC_DEFAULT_SONNET_MODEL: primaryLabel,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: haikuLabel,
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
  };

  const updated: JsonObject = { ...base, env: nextEnv };
  atomicWriteFile(CLAUDE_SETTINGS_PATH, JSON.stringify(updated, null, 2) + '\n');

  const state = readState();
  state.desired = true;
  state.appliedAt = new Date().toISOString();
  state.appliedByPid = process.pid;
  writeState(state);

  return {
    settingsPath: CLAUDE_SETTINGS_PATH,
    backupPath,
    baselinePath: CLAUDE_BASELINE_PATH,
    baselineSource: baseline.source,
    baselineExisted: baseline.existed,
  };
}

function buildRestoreTarget(
  config: Buddy2Config,
  current: { raw: string; json: JsonObject },
): { raw: string; source: string } {
  const baseline = readBaseline();
  if (baseline && baseline.existed && typeof baseline.content === 'string') {
    try {
      const parsed = JSON.parse(baseline.content) as unknown;
      if (isObject(parsed) && isPlainNative(parsed, config)) {
        return { raw: withTrailingNewline(baseline.content), source: baseline.source };
      }
    } catch {
      // fall through to synthesis
    }
  }

  // No usable clean baseline (legacy polluted install): rebuild native Anthropic config.
  let sourceObj: JsonObject = current.json;
  if (baseline && typeof baseline.content === 'string') {
    try {
      const parsed = JSON.parse(baseline.content) as unknown;
      if (isObject(parsed)) sourceObj = parsed;
    } catch {
      // keep current
    }
  }
  const native = stripBuddyOverrides(sourceObj);
  return { raw: JSON.stringify(native, null, 2) + '\n', source: 'synthesized-native' };
}

/**
 * Restore ~/.claude/settings.json to the user's native Anthropic config.
 * Safe to call on every exit path: idempotent, never overwrites a config that buddy-switch
 * does not own (e.g. after cc-switch took over), and always keeps an archive copy.
 */
export function restoreClaudeNativeSettings(options: RestoreOptions = {}): RestoreResult {
  const config = loadConfig();
  const reason = options.reason ?? 'manual';
  const state = readState();

  const result: RestoreResult = {
    restored: false,
    skipped: null,
    reason,
    settingsPath: CLAUDE_SETTINGS_PATH,
    modeBefore: 'missing',
    modeAfter: 'missing',
    targetSource: null,
    backupPath: null,
    desired: state.desired,
  };

  if (options.expectedPid !== undefined && (state.appliedAt === null || state.appliedByPid !== options.expectedPid)) {
    result.skipped = 'owner-changed';
    result.modeBefore = classifyClaudeSettings(tryReadSettingsSnapshot()?.json ?? null, config);
    result.modeAfter = result.modeBefore;
    return result;
  }

  let snapshot: { raw: string; json: JsonObject } | null = null;
  let unparseable = false;
  try {
    snapshot = readSettingsSnapshot();
  } catch {
    unparseable = true;
  }
  result.modeBefore = unparseable ? 'native' : classifyClaudeSettings(snapshot?.json ?? null, config);

  if (unparseable) {
    result.skipped = 'unparseable-settings';
  } else if (!snapshot) {
    result.skipped = 'settings-missing';
  } else if (result.modeBefore !== 'buddy-switch') {
    result.skipped = 'not-owned-by-buddy-switch';
  } else {
    const target = buildRestoreTarget(config, snapshot);
    try {
      fs.mkdirSync(CLAUDE_BACKUP_DIR, { recursive: true });
      const archive = path.join(CLAUDE_BACKUP_DIR, `buddy-settings.${Date.now()}.json`);
      fs.writeFileSync(archive, snapshot.raw, 'utf8');
      result.backupPath = archive;
    } catch {
      result.backupPath = null;
    }
    atomicWriteFile(CLAUDE_SETTINGS_PATH, target.raw);
    result.restored = true;
    result.targetSource = target.source;
    try {
      result.modeAfter = classifyClaudeSettings(JSON.parse(target.raw) as JsonObject, config);
    } catch {
      result.modeAfter = 'native';
    }
  }
  result.modeAfter = result.restored ? result.modeAfter : result.modeBefore;

  // --- update lifecycle state -------------------------------------------------
  const hadApplied = state.appliedAt !== null;
  if (options.desired === false) state.desired = false;
  else if (options.desired === true) state.desired = true;

  if (result.restored) {
    state.appliedAt = null;
    state.appliedByPid = null;
  } else if (
    hadApplied &&
    (result.skipped === 'not-owned-by-buddy-switch' || result.skipped === 'settings-missing' || result.skipped === 'unparseable-settings')
  ) {
    // Someone else (cc-switch / the user) rewrote the settings while we were active:
    // yield ownership and do NOT re-apply on next start.
    state.appliedAt = null;
    state.appliedByPid = null;
    if (options.desired === undefined) state.desired = false;
  }

  state.lastRestoredAt = new Date().toISOString();
  state.lastRestoreReason = reason;
  state.lastRestoreMode = result.modeAfter;
  state.lastRestoreResult = result.restored ? `restored:${result.targetSource}` : `skipped:${result.skipped}`;
  result.desired = state.desired;
  if (options.expectedPid === undefined || result.restored || hadApplied) writeState(state);
  return result;
}

export function readClaudeSettingsStatus(config: Buddy2Config): ClaudeSettingsStatus {
  const state = readState();
  const baseline = readBaseline();
  const snapshot = tryReadSettingsSnapshot();
  const mode = classifyClaudeSettings(snapshot?.json ?? null, config);
  const env = snapshot ? getEnv(snapshot.json) : {};
  const baseUrl = typeof env.ANTHROPIC_BASE_URL === 'string' ? env.ANTHROPIC_BASE_URL : null;
  const model = typeof env.ANTHROPIC_MODEL === 'string' ? env.ANTHROPIC_MODEL : null;
  const haikuModel = typeof env.ANTHROPIC_DEFAULT_HAIKU_MODEL === 'string' ? env.ANTHROPIC_DEFAULT_HAIKU_MODEL : null;
  return {
    exists: Boolean(snapshot),
    settingsPath: CLAUDE_SETTINGS_PATH,
    baseUrl,
    model,
    haikuModel,
    isPointingToBuddy2: mode === 'buddy-switch',
    mode,
    desiredActive: state.desired,
    appliedAt: state.appliedAt,
    appliedByPid: state.appliedByPid,
    baselineAvailable: Boolean(baseline),
    baselineSource: baseline?.source ?? null,
    baselineSavedAt: baseline?.savedAt ?? null,
    lastRestoredAt: state.lastRestoredAt,
    lastRestoreReason: state.lastRestoreReason,
  };
}

// ---------------------------------------------------------------------------
// startup reconcile + crash guardian
// ---------------------------------------------------------------------------

export interface ReconcileResult {
  action: 'reapplied' | 'restored-residual' | 'adopted-legacy' | 'unchanged';
  restored?: RestoreResult;
  mode: ClaudeConfigMode;
  desired: boolean;
}

/**
 * Called when `serve` starts.
 * - desired=true  (previous session was switched on, incl. crash/kill): re-apply.
 * - desired=false but settings still point at us (residual): restore native.
 * - legacy install without state file: adopt as switched-on and capture the baseline.
 */
export function reconcileClaudeOnStartup(config: Buddy2Config): ReconcileResult {
  const state = readState();
  const snapshot = tryReadSettingsSnapshot();
  const mode = classifyClaudeSettings(snapshot?.json ?? null, config);
  const owned = mode === 'buddy-switch';

  if (!claudeStateFileExists()) {
    if (owned) {
      ensureBaseline(config);
      applyClaudeSettings(config);
      return { action: 'adopted-legacy', mode: 'buddy-switch', desired: true };
    }
    return { action: 'unchanged', mode, desired: state.desired };
  }

  if (state.desired) {
    ensureBaseline(config);
    applyClaudeSettings(config);
    return { action: 'reapplied', mode: 'buddy-switch', desired: true };
  }

  if (owned) {
    const restored = restoreClaudeNativeSettings({ reason: 'startup-residual-recovery', desired: false });
    return { action: 'restored-residual', restored, mode: restored.modeAfter, desired: false };
  }

  return { action: 'unchanged', mode, desired: false };
}

/**
 * Detached watchdog process: if the gateway dies without going through a graceful path
 * (SIGKILL, crash, power loss of the process), it restores Claude Code settings within ~250ms.
 */
export function runGuardian(parentPid: number): void {
  const startedAt = Date.now();
  const maxLifetimeMs = 7 * 24 * 60 * 60 * 1000;

  const tick = () => {
    let alive = true;
    try {
      process.kill(parentPid, 0);
    } catch {
      alive = false;
    }
    if (!alive) {
      try {
        const state = readState();
        if (state.appliedAt !== null && state.appliedByPid === parentPid) {
          const res = restoreClaudeNativeSettings({ reason: 'guardian:gateway-process-died', expectedPid: parentPid });
          appendGuardianLog(
            `parent=${parentPid} restored=${res.restored} skipped=${res.skipped ?? '-'} modeAfter=${res.modeAfter}`,
          );
        }
      } catch (error) {
        appendGuardianLog(`parent=${parentPid} restore-error=${error instanceof Error ? error.message : String(error)}`);
      }
      process.exit(0);
    }
    if (Date.now() - startedAt > maxLifetimeMs) process.exit(0);
    setTimeout(tick, 250);
  };
  tick();
}

function appendGuardianLog(line: string): void {
  try {
    fs.mkdirSync(BUDDY2_DIR, { recursive: true });
    fs.appendFileSync(path.join(BUDDY2_DIR, 'guardian.log'), `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // non-fatal
  }
}

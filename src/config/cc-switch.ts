import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Buddy2Config } from '../types.ts';

export const CC_SWITCH_DIR = path.join(os.homedir(), '.cc-switch');
export const CC_SWITCH_DB_PATH = process.env.BUDDY2_CC_SWITCH_DB || path.join(CC_SWITCH_DIR, 'cc-switch.db');

type JsonObject = Record<string, unknown>;

export interface ContaminatedProvider {
  id: string;
  name: string;
  isCurrent: boolean;
  /** env keys that still carry buddy-switch residue, e.g. ["ANTHROPIC_AUTH_TOKEN"] */
  fields: string[];
}

export interface CcSwitchInspection {
  available: boolean;
  dbPath: string;
  error?: string;
  claudeProxyEnabled: boolean | null;
  contaminatedProviders: ContaminatedProvider[];
  liveBackupContaminated: boolean;
  liveBackupFields: string[];
  clean: boolean;
}

export interface CcSwitchRepairResult extends CcSwitchInspection {
  applied: boolean;
  backupPath: string | null;
  repairedProviders: string[];
  repairedLiveBackup: boolean;
  message: string;
}

function sqliteBin(): string | null {
  try {
    execFileSync('sqlite3', ['--version'], { stdio: 'ignore' });
    return 'sqlite3';
  } catch {
    return null;
  }
}

function runSqliteJson(dbPath: string, sql: string): JsonObject[] {
  const uri = `file:${dbPath}?mode=ro`;
  const out = execFileSync('sqlite3', ['-json', uri, sql], { encoding: 'utf8', timeout: 8000 });
  const text = out.trim();
  if (!text) return [];
  return JSON.parse(text) as JsonObject[];
}

function runSqlite(dbPath: string, sql: string): void {
  execFileSync('sqlite3', [dbPath], { input: `.timeout 5000\n${sql}\n`, encoding: 'utf8', timeout: 8000 });
}

function parseJson(text: string): JsonObject | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as JsonObject) : null;
  } catch {
    return null;
  }
}

function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0';
}

/** env keys in a Claude settings snippet that identify buddy-switch's local proxy. */
export function findBuddyResidue(settings: JsonObject, config: Buddy2Config): string[] {
  const env = settings.env;
  if (!env || typeof env !== 'object' || Array.isArray(env)) return [];
  const record = env as JsonObject;
  const fields: string[] = [];

  const base = typeof record.ANTHROPIC_BASE_URL === 'string' ? record.ANTHROPIC_BASE_URL.trim() : '';
  if (base) {
    try {
      const u = new URL(base);
      const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
      if (isLoopbackHostname(u.hostname) && port === config.port) fields.push('ANTHROPIC_BASE_URL');
    } catch {
      // ignore unparsable URL
    }
  }

  const token = typeof record.ANTHROPIC_AUTH_TOKEN === 'string' ? record.ANTHROPIC_AUTH_TOKEN.trim() : '';
  if (token && (token === config.localToken || token.startsWith('sk-buddy2-'))) fields.push('ANTHROPIC_AUTH_TOKEN');

  return fields;
}

function stripResidue(settings: JsonObject, fields: string[]): JsonObject {
  const next: JsonObject = { ...settings };
  if (next.env && typeof next.env === 'object' && !Array.isArray(next.env)) {
    const env: JsonObject = { ...(next.env as JsonObject) };
    for (const key of fields) delete env[key];
    next.env = env;
  }
  return next;
}

function stripAllAnthropicEnv(settings: JsonObject): JsonObject {
  const next: JsonObject = { ...settings };
  if (next.env && typeof next.env === 'object' && !Array.isArray(next.env)) {
    const env: JsonObject = { ...(next.env as JsonObject) };
    for (const key of Object.keys(env)) {
      if (key.startsWith('ANTHROPIC_') || key === 'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS') delete env[key];
    }
    next.env = env;
  }
  return next;
}

export function inspectCcSwitch(config: Buddy2Config, dbPath = CC_SWITCH_DB_PATH): CcSwitchInspection {
  const inspection: CcSwitchInspection = {
    available: false,
    dbPath,
    claudeProxyEnabled: null,
    contaminatedProviders: [],
    liveBackupContaminated: false,
    liveBackupFields: [],
    clean: true,
  };
  if (!sqliteBin()) {
    inspection.error = '未找到 sqlite3 命令，无法读取 cc-switch 数据库';
    return inspection;
  }
  if (!fs.existsSync(dbPath)) {
    inspection.error = `未找到 cc-switch 数据库: ${dbPath}`;
    return inspection;
  }
  try {
    const providers = runSqliteJson(
      dbPath,
      "select id, name, is_current as isCurrent, settings_config as settingsConfig from providers where app_type='claude';",
    );
    for (const row of providers) {
      const parsed = parseJson(String(row.settingsConfig ?? ''));
      if (!parsed) continue;
      const fields = findBuddyResidue(parsed, config);
      if (fields.length > 0) {
        inspection.contaminatedProviders.push({
          id: String(row.id ?? ''),
          name: String(row.name ?? ''),
          isCurrent: Number(row.isCurrent ?? 0) === 1,
          fields,
        });
      }
    }

    const backups = runSqliteJson(dbPath, "select app_type as appType, original_config as originalConfig from proxy_live_backup where app_type='claude';");
    for (const row of backups) {
      const parsed = parseJson(String(row.originalConfig ?? ''));
      if (!parsed) continue;
      const fields = findBuddyResidue(parsed, config);
      if (fields.length > 0) {
        inspection.liveBackupContaminated = true;
        inspection.liveBackupFields = fields;
      }
    }

    try {
      const proxyRows = runSqliteJson(dbPath, "select proxy_enabled as proxyEnabled from proxy_config where app_type='claude';");
      if (proxyRows.length > 0) inspection.claudeProxyEnabled = Number(proxyRows[0].proxyEnabled ?? 0) === 1;
    } catch {
      // proxy_config table may be missing in older cc-switch versions
    }

    inspection.available = true;
    inspection.clean = inspection.contaminatedProviders.length === 0 && !inspection.liveBackupContaminated;
  } catch (error) {
    inspection.error = error instanceof Error ? error.message : String(error);
  }
  return inspection;
}

function hex(text: string): string {
  return Buffer.from(text, 'utf8').toString('hex');
}

function sqlQuote(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

export function repairCcSwitch(
  config: Buddy2Config,
  options: { dbPath?: string; apply?: boolean } = {},
): CcSwitchRepairResult {
  const dbPath = options.dbPath ?? CC_SWITCH_DB_PATH;
  const inspection = inspectCcSwitch(config, dbPath);
  const result: CcSwitchRepairResult = {
    ...inspection,
    applied: false,
    backupPath: null,
    repairedProviders: [],
    repairedLiveBackup: false,
    message: '',
  };
  if (!inspection.available) {
    result.message = inspection.error ?? 'cc-switch 不可用';
    return result;
  }
  if (inspection.clean) {
    result.message = 'cc-switch 配置未发现 buddy-switch 残留，无需修复';
    return result;
  }
  if (!options.apply) {
    result.message = 'dry-run：发现残留，未修改。加 --apply 才会先备份数据库再清理（建议先退出 cc-switch 应用）。';
    return result;
  }

  // 1) consistent backup before writing anything
  const backupDir = path.join(path.dirname(dbPath), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const backupPath = path.join(backupDir, `db_backup_before_buddy_repair_${stamp}.db`);
  execFileSync('sqlite3', [dbPath], {
    input: `.timeout 5000\n.backup ${sqlQuote(backupPath)}\n`,
    encoding: 'utf8',
    timeout: 15000,
  });
  if (!fs.existsSync(backupPath)) {
    throw new Error(`cc-switch 数据库备份失败: ${backupPath}`);
  }
  result.backupPath = backupPath;

  // 2) clean provider configs + live backup snapshot
  const statements: string[] = ['BEGIN IMMEDIATE;'];
  const providers = runSqliteJson(
    dbPath,
    "select id, settings_config as settingsConfig from providers where app_type='claude';",
  );
  for (const row of providers) {
    const parsed = parseJson(String(row.settingsConfig ?? ''));
    if (!parsed) continue;
    const fields = findBuddyResidue(parsed, config);
    if (fields.length === 0) continue;
    const cleaned = JSON.stringify(stripResidue(parsed, fields));
    statements.push(
      `UPDATE providers SET settings_config = CAST(X'${hex(cleaned)}' AS TEXT) WHERE id=${sqlQuote(String(row.id))} AND app_type='claude';`,
    );
    result.repairedProviders.push(String(row.id));
  }

  const backups = runSqliteJson(dbPath, "select original_config as originalConfig from proxy_live_backup where app_type='claude';");
  for (const row of backups) {
    const parsed = parseJson(String(row.originalConfig ?? ''));
    if (!parsed) continue;
    const fields = findBuddyResidue(parsed, config);
    if (fields.length === 0) continue;
    // cc-switch restores original_config when its local proxy is turned off; make sure that
    // snapshot is native Anthropic rather than buddy-switch's dead 127.0.0.1:<port> config.
    const native = JSON.stringify(stripAllAnthropicEnv(parsed));
    statements.push(
      `UPDATE proxy_live_backup SET original_config = CAST(X'${hex(native)}' AS TEXT) WHERE app_type='claude';`,
    );
    result.repairedLiveBackup = true;
  }
  statements.push('COMMIT;');
  runSqlite(dbPath, statements.join('\n'));

  result.applied = true;
  result.message = `已备份数据库到 ${backupPath}，清理 provider ${result.repairedProviders.length} 个，修复 live backup=${result.repairedLiveBackup}`;
  return result;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectCcSwitch, repairCcSwitch } from '../src/config/cc-switch.ts';
import type { Buddy2Config } from '../src/types.ts';

const config: Buddy2Config = {
  port: 3456,
  host: '127.0.0.1',
  localToken: 'sk-buddy2-local',
  activeProviderId: null,
  activeHaikuProviderId: null,
  fallbackProviderIds: [],
  providers: [],
};

function hasSqlite3(): boolean {
  try {
    execFileSync('sqlite3', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function sqlite(dbPath: string, sql: string): string {
  return execFileSync('sqlite3', [dbPath], { input: sql, encoding: 'utf8' });
}

function makeFakeCcSwitchDb(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-switch-fake-'));
  const dbPath = path.join(dir, 'cc-switch.db');
  const deepseek = JSON.stringify({
    env: {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'sk-buddy2-local',
      ANTHROPIC_MODEL: 'deepseek-flash',
    },
  });
  const suning = JSON.stringify({
    env: { ANTHROPIC_BASE_URL: 'http://oneapi.cnsuning.com/v1', ANTHROPIC_AUTH_TOKEN: 'sk-other-user-key', ANTHROPIC_MODEL: 'Doubao-Seed-2.0-Code' },
  });
  const liveBackup = JSON.stringify({
    env: {
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_AUTH_TOKEN: 'sk-buddy2-local',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:3456',
      ANTHROPIC_MODEL: 'cb-deepseek-v4.1-flash',
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
    },
    includeCoAuthoredBy: false,
  });
  const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex');
  sqlite(
    dbPath,
    `
    CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT, is_current INTEGER);
    CREATE TABLE proxy_live_backup (app_type TEXT PRIMARY KEY, original_config TEXT, backed_up_at TEXT);
    CREATE TABLE proxy_config (app_type TEXT PRIMARY KEY, proxy_enabled INTEGER);
    INSERT INTO providers VALUES ('207522dc-6676-43d5-8dfa-f972344af8ee','claude','DeepSeek', CAST(X'${hex(deepseek)}' AS TEXT), 1);
    INSERT INTO providers VALUES ('6296fb5b-3c4e-44eb-b689-6f9a55e98ba1','claude','suning', CAST(X'${hex(suning)}' AS TEXT), 0);
    INSERT INTO providers VALUES ('claude-official','claude','Claude Official','{"env":{}}', 0);
    INSERT INTO proxy_live_backup VALUES ('claude', CAST(X'${hex(liveBackup)}' AS TEXT), '2026-12-31T08:49:00Z');
    INSERT INTO proxy_config VALUES ('claude', 1);
  `,
  );
  return { dir, dbPath };
}

test('cc-switch inspect flags buddy-switch residue in providers and proxy_live_backup', (t) => {
  if (!hasSqlite3()) return t.skip('sqlite3 CLI not available');
  const { dbPath } = makeFakeCcSwitchDb();
  const found = inspectCcSwitch(config, dbPath);
  assert.equal(found.available, true);
  assert.equal(found.clean, false);
  assert.equal(found.claudeProxyEnabled, true);
  assert.equal(found.contaminatedProviders.length, 1);
  assert.equal(found.contaminatedProviders[0].name, 'DeepSeek');
  assert.equal(found.contaminatedProviders[0].isCurrent, true);
  assert.deepEqual(found.contaminatedProviders[0].fields, ['ANTHROPIC_AUTH_TOKEN']);
  assert.equal(found.liveBackupContaminated, true);
  assert.deepEqual(found.liveBackupFields, ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']);
});

test('cc-switch repair is dry-run by default, and --apply backs up the DB then cleans only buddy residue', (t) => {
  if (!hasSqlite3()) return t.skip('sqlite3 CLI not available');
  const { dbPath } = makeFakeCcSwitchDb();

  const dry = repairCcSwitch(config, { dbPath });
  assert.equal(dry.applied, false);
  assert.equal(dry.clean, false);
  assert.match(dry.message, /dry-run/);
  assert.equal(inspectCcSwitch(config, dbPath).clean, false, 'dry-run must not modify the DB');

  const applied = repairCcSwitch(config, { dbPath, apply: true });
  assert.equal(applied.applied, true);
  assert.equal(applied.repairedProviders.length, 1);
  assert.equal(applied.repairedLiveBackup, true);
  assert.ok(applied.backupPath && fs.existsSync(applied.backupPath), 'DB backup must exist');
  assert.ok(applied.backupPath!.includes(`${path.sep}backups${path.sep}`));
  // backup still contains the polluted original
  assert.match(execFileSync('sqlite3', [applied.backupPath!, "select settings_config from providers where name='DeepSeek';"], { encoding: 'utf8' }), /sk-buddy2-local/);

  const after = inspectCcSwitch(config, dbPath);
  assert.equal(after.clean, true);
  assert.equal(after.contaminatedProviders.length, 0);
  assert.equal(after.liveBackupContaminated, false);

  const deepseek = JSON.parse(
    execFileSync('sqlite3', [dbPath, "select settings_config from providers where name='DeepSeek';"], { encoding: 'utf8' }).trim(),
  );
  assert.deepEqual(deepseek, {
    env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_MODEL: 'deepseek-flash' },
  });

  const suning = execFileSync('sqlite3', [dbPath, "select settings_config from providers where name='suning';"], { encoding: 'utf8' });
  assert.match(suning, /sk-other-user-key/, 'unrelated providers must be untouched');

  const liveBackup = JSON.parse(
    execFileSync('sqlite3', [dbPath, "select original_config from proxy_live_backup where app_type='claude';"], { encoding: 'utf8' }).trim(),
  );
  assert.deepEqual(liveBackup, { env: {}, includeCoAuthoredBy: false });
});

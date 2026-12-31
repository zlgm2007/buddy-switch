import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkCodebuddyStatus, readCodebuddyCredentials } from '../src/config/codebuddy-auth.ts';
import { renderConsoleHtml } from '../src/web/console.ts';

test('readCodebuddyCredentials handles missing, valid, and expired credential files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy2-auth-'));
  const missingFile = path.join(tmpDir, 'missing.info');
  assert.equal(readCodebuddyCredentials(missingFile).valid, false);

  const validFile = path.join(tmpDir, 'valid.info');
  fs.writeFileSync(
    validFile,
    JSON.stringify({ auth: { accessToken: 'tok_123', expiresAt: Date.now() + 60_000 } }),
    'utf8',
  );
  assert.equal(readCodebuddyCredentials(validFile).valid, true);

  const expiredFile = path.join(tmpDir, 'expired.info');
  fs.writeFileSync(
    expiredFile,
    JSON.stringify({ auth: { accessToken: 'tok_old', expiresAt: Date.now() - 60_000 } }),
    'utf8',
  );
  assert.equal(readCodebuddyCredentials(expiredFile).valid, false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('checkCodebuddyStatus reports not installed for missing binary', () => {
  const status = checkCodebuddyStatus('nonexistent-codebuddy-binary-xyz');
  assert.equal(status.installed, false);
  assert.equal(status.authenticated, false);
});

test('renderConsoleHtml includes CodeBuddy install and login onboarding hooks', () => {
  const html = renderConsoleHtml();
  assert.match(html, /\/api\/codebuddy\/install/);
  assert.match(html, /\/api\/codebuddy\/login/);
  assert.match(html, /\/api\/codebuddy\/recheck/);
});

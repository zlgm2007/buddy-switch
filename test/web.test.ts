import assert from 'node:assert/strict';
import test from 'node:test';
import { renderConsoleHtml } from '../src/web/console.ts';

test('renderConsoleHtml renders self-contained dashboard with API hooks', () => {
  const html = renderConsoleHtml();
  assert.match(html, /<!DOCTYPE html>/);
  assert.ok(html.includes("<h1>Buddy Switch</h1>"));
  assert.match(html, /\/api\/state/);
  assert.match(html, /\/api\/switch/);
  assert.match(html, /\/api\/claude\/apply/);
  assert.match(html, /\/api\/import/);
});

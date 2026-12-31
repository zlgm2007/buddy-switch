import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCodebuddyHelpModels } from '../src/config/codebuddy-cli.ts';
import { buildCodebuddyPrompt, parseCodebuddyOutputBlocks } from '../src/proxy/codebuddy-runner.ts';

test('parseCodebuddyHelpModels extracts supported model IDs', () => {
  const sample = '  --model <model>  Model ID. Currently supported: (hy4, deepseek-v4.1-flash, glm-5.3-flash)';
  assert.deepEqual(parseCodebuddyHelpModels(sample), ['hy4', 'deepseek-v4.1-flash', 'glm-5.3-flash']);
});

test('buildCodebuddyPrompt formats system, tools, and conversation turns', () => {
  const prompt = buildCodebuddyPrompt({
    model: 'claude-sonnet',
    system: 'Be concise',
    tools: [{ name: 'bash', description: 'Run command', input_schema: { type: 'object' } }],
    messages: [{ role: 'user', content: 'List files' }],
  });

  assert.match(prompt, /<system>\nBe concise\n<\/system>/);
  assert.match(prompt, /<available_tools>/);
  assert.match(prompt, /\[USER\]:\nList files/);
});

test('parseCodebuddyOutputBlocks parses tool_call tags into Anthropic tool_use blocks', () => {
  const text = 'Let me check.\n<buddy2_tool_call>{"name":"bash","input":{"cmd":"ls"}}</buddy2_tool_call>';
  const parsed = parseCodebuddyOutputBlocks(text);
  assert.equal(parsed.stopReason, 'tool_use');
  assert.equal(parsed.content.length, 2);
  assert.equal(parsed.content[0].type, 'text');
  assert.equal(parsed.content[1].type, 'tool_use');
  assert.equal(parsed.content[1].name, 'bash');
  assert.deepEqual(parsed.content[1].input, { cmd: 'ls' });
});

test('buildCodebuddyPrompt caps deeply nested tool results instead of overflowing the proxy stack', () => {
  let content: unknown = 'deep';
  for (let i = 0; i < 200; i++) {
    content = [{ type: 'tool_result', tool_use_id: `tool-${i}`, content }];
  }
  const prompt = buildCodebuddyPrompt({
    model: 'claude-sonnet',
    messages: [{ role: 'user', content: content as never }],
  });
  assert.match(prompt, /nested content omitted: depth limit/);
});

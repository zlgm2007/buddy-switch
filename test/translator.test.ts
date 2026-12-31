import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateAnthropicInputTokens } from '../src/proxy/tokenizer.ts';
import {
  anthropicToOpenAIRequest,
  openAIToAnthropicResponse,
  streamOpenAIToAnthropic,
} from '../src/proxy/translator.ts';

test('anthropicToOpenAIRequest strips thinking blocks and maps tool_use/tool_result', () => {
  const req = anthropicToOpenAIRequest(
    {
      model: 'claude-3-7-sonnet',
      system: [{ type: 'text', text: 'You are a coding assistant.' }],
      max_tokens: 1024,
      tools: [
        {
          name: 'read_file',
          description: 'Read a file',
          input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
      ],
      messages: [
        { role: 'user', content: 'Read foo.txt' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'internal reasoning' },
            { type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'foo.txt' } },
          ],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'hello world' }],
        },
      ],
    },
    'deepseek-chat',
  );

  assert.equal(req.model, 'deepseek-chat');
  const msgs = req.messages as Array<Record<string, unknown>>;
  assert.equal(msgs.length, 4);
  assert.equal(msgs[0].role, 'system');
  assert.equal(msgs[2].role, 'assistant');
  assert.ok(Array.isArray(msgs[2].tool_calls));
  assert.equal(msgs[3].role, 'tool');
  assert.equal(msgs[3].tool_call_id, 'call_1');
  assert.equal(msgs[3].content, 'hello world');
});

test('openAIToAnthropicResponse converts text and tool_calls', () => {
  const resp = openAIToAnthropicResponse(
    {
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: 'Let me check that.',
            tool_calls: [
              {
                id: 'tc_123',
                type: 'function',
                function: { name: 'bash', arguments: '{"cmd":"ls"}' },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 12, completion_tokens: 8 },
    },
    'claude-sonnet-4',
  );

  assert.equal(resp.stop_reason, 'tool_use');
  const content = resp.content as Array<Record<string, unknown>>;
  assert.equal(content.length, 2);
  assert.equal(content[0].type, 'text');
  assert.equal(content[1].type, 'tool_use');
  assert.deepEqual(content[1].input, { cmd: 'ls' });
});

test('streamOpenAIToAnthropic emits valid Anthropic SSE sequence', async () => {
  const sseLines = [
    'data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"ls","arguments":"{\\"dir\\":"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\".\\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
    'data: [DONE]\n\n',
  ];

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const line of sseLines) {
        controller.enqueue(enc.encode(line));
      }
      controller.close();
    },
  });

  const events: Array<{ event: string; data: unknown }> = [];
  const usage = await streamOpenAIToAnthropic(stream, 'claude-sonnet', (event, data) => {
    events.push({ event, data });
  });

  assert.equal(usage.inputTokens, 10);
  assert.equal(usage.outputTokens, 5);
  assert.equal(events[0].event, 'message_start');
  assert.equal(events[events.length - 1].event, 'message_stop');
  assert.ok(events.some((e) => e.event === 'content_block_delta'));
});

test('estimateAnthropicInputTokens returns positive integer', () => {
  const tokens = estimateAnthropicInputTokens({
    system: 'Be helpful',
    messages: [{ role: 'user', content: '你好世界 hello world' }],
  });
  assert.ok(tokens > 1);
});

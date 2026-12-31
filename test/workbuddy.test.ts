import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultConfig, isWorkBuddySource, syncProvidersBySource } from '../src/config/store.ts';
import { normalizeChatCompletionsUrl, parseWorkBuddyModels } from '../src/config/workbuddy.ts';

test('normalizeChatCompletionsUrl handles base, /v1, and full URLs', () => {
  assert.equal(
    normalizeChatCompletionsUrl('https://api.example.com'),
    'https://api.example.com/v1/chat/completions',
  );
  assert.equal(
    normalizeChatCompletionsUrl('https://api.example.com/v1/'),
    'https://api.example.com/v1/chat/completions',
  );
  assert.equal(
    normalizeChatCompletionsUrl('https://api.example.com/v1/chat/completions'),
    'https://api.example.com/v1/chat/completions',
  );
});

test('parseWorkBuddyModels imports OpenAI and Anthropic providers', () => {
  const sample = JSON.stringify({
    models: [
      {
        id: 'deepseek-chat',
        name: 'DeepSeek Chat',
        vendor: 'Custom',
        apiKey: 'sk-test-1',
        url: 'https://api.deepseek.com/v1',
        supportsToolCall: true,
      },
      {
        id: 'hunyuan-pro',
        vendor: 'TokenHub',
        apiKey: 'sk-test-2',
        url: 'https://tokenhub.tencentcloudmaas.com/plan/anthropic',
      },
    ],
  });

  const providers = parseWorkBuddyModels(sample);
  assert.equal(providers.length, 2);
  assert.equal(providers[0].protocol, 'openai');
  assert.equal(providers[0].url, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(providers[1].protocol, 'anthropic');
});

test('syncProvidersBySource prunes deleted WorkBuddy models while keeping manual ones', () => {
  const cfg = defaultConfig();
  cfg.providers = [
    {
      id: 'wb-deleted',
      name: 'Deleted WB Model',
      protocol: 'openai',
      url: 'https://api.example.com/v1/chat/completions',
      apiKey: 'sk-1',
      model: 'deleted-model',
      source: '/Users/test/.workbuddy-ai/models.json',
    },
    {
      id: 'manual-keep',
      name: 'Manual Model',
      protocol: 'openai',
      url: 'https://api.example.com/v1/chat/completions',
      apiKey: 'sk-2',
      model: 'manual-model',
      source: 'web-console',
    },
  ];
  cfg.activeProviderId = 'wb-deleted';

  const res = syncProvidersBySource(cfg, [], (p) => isWorkBuddySource(p.source));
  assert.equal(res.removed, 1);
  assert.equal(cfg.providers.length, 1);
  assert.equal(cfg.providers[0].id, 'manual-keep');
  assert.equal(cfg.activeProviderId, 'manual-keep');
});

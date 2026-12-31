import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ModelProvider } from '../types.ts';

export interface WorkBuddyRawModel {
  id?: string;
  name?: string;
  vendor?: string;
  apiKey?: string;
  url?: string;
  baseUrl?: string;
  supportsToolCall?: boolean;
  supportsImages?: boolean;
  protocol?: string;
}

export interface WorkBuddyModelsFile {
  models?: WorkBuddyRawModel[];
}

export function getDefaultWorkBuddyPaths(): string[] {
  const home = os.homedir();
  return [
    path.join(home, '.workbuddy-ai', 'models.json'),
    path.join(home, '.workbuddy', 'models.json'),
    path.join(home, '.codebuddy', 'models.json'),
  ];
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function normalizeChatCompletionsUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed;
  }
  if (trimmed.endsWith('/v1')) {
    return `${trimmed}/chat/completions`;
  }
  return `${trimmed}/v1/chat/completions`;
}

export function parseWorkBuddyModels(rawJson: string, sourceLabel = 'workbuddy-models.json'): ModelProvider[] {
  const parsed = JSON.parse(rawJson) as WorkBuddyModelsFile | WorkBuddyRawModel[];
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.models) ? parsed.models : [];

  const providers: ModelProvider[] = [];
  for (const item of list) {
    const modelId = item.id?.trim();
    const rawUrl = (item.url ?? item.baseUrl ?? '').trim();
    const apiKey = (item.apiKey ?? '').trim();
    if (!modelId || !rawUrl) continue;

    const isAnthropic =
      item.protocol?.toLowerCase() === 'anthropic' ||
      rawUrl.includes('/anthropic') ||
      rawUrl.endsWith('/v1/messages');

    const vendorPrefix = item.vendor ? slugify(item.vendor) : 'wb';
    const id = `${vendorPrefix}-${slugify(modelId)}`;

    providers.push({
      id,
      name: item.name?.trim() || `${item.vendor || 'WorkBuddy'}: ${modelId}`,
      protocol: isAnthropic ? 'anthropic' : 'openai',
      url: isAnthropic ? rawUrl.replace(/\/+$/, '') : normalizeChatCompletionsUrl(rawUrl),
      apiKey: apiKey || 'ollama',
      model: modelId,
      source: sourceLabel,
      supportsToolCall: item.supportsToolCall ?? true,
      supportsImages: item.supportsImages ?? false,
    });
  }
  return providers;
}

export function importFromWorkBuddy(customPath?: string): {
  foundPaths: string[];
  providers: ModelProvider[];
} {
  const candidates = customPath ? [path.resolve(customPath)] : getDefaultWorkBuddyPaths();
  const foundPaths: string[] = [];
  const providers: ModelProvider[] = [];

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    foundPaths.push(filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    providers.push(...parseWorkBuddyModels(content, filePath));
  }

  return { foundPaths, providers };
}

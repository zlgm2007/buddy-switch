import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ModelProvider } from '../types.ts';

export const CODEBUDDY_FALLBACK_MODELS = [
  'hy4.1-flash-paid',
  'hy4.1-flash',
  'space-bunny',
  'deepseek-v4.1-flash',
  'deepseek-v4-pro',
  'glm-5.3-flash',
  'mimo-v2.6-pro',
  'hy4std',
  'hy4',
];

export function parseCodebuddyHelpModels(helpText: string): string[] {
  const match = helpText.match(/Currently supported:\s*\(([^)]+)\)/);
  if (!match) return [];
  return match[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

interface CatalogEntry {
  id: string;
  name?: string;
  credits?: string;
}

export function loadCodebuddyLocalCatalog(
  storageDir = path.join(os.homedir(), '.codebuddy', 'local_storage'),
): Map<string, CatalogEntry> {
  const result = new Map<string, CatalogEntry>();
  if (!fs.existsSync(storageDir)) return result;

  let bestStoredAt = -1;
  let bestModels: CatalogEntry[] = [];

  try {
    for (const file of fs.readdirSync(storageDir)) {
      if (!file.endsWith('.info')) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(storageDir, file), 'utf8')) as unknown;
        const entry = Array.isArray(raw) ? raw[0] : raw;
        const data = (entry as { data?: { models?: CatalogEntry[] }; storedAt?: number })?.data;
        const storedAt = Number((entry as { storedAt?: number })?.storedAt ?? 0);
        if (Array.isArray(data?.models) && storedAt >= bestStoredAt) {
          bestStoredAt = storedAt;
          bestModels = data.models;
        }
      } catch {
        // ignore unreadable info file
      }
    }
  } catch {
    return result;
  }

  for (const m of bestModels) {
    if (m?.id) result.set(m.id, m);
  }
  return result;
}

export function discoverCodebuddyCliModels(command = 'codebuddy'): {
  cliFound: boolean;
  providers: ModelProvider[];
} {
  let helpText = '';
  let cliFound = false;

  try {
    helpText = execFileSync(command, ['--help'], {
      encoding: 'utf8',
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    cliFound = true;
  } catch {
    cliFound = false;
  }

  const parsedIds = parseCodebuddyHelpModels(helpText);
  const catalog = loadCodebuddyLocalCatalog();

  const mergedIds = new Set<string>(parsedIds.length > 0 ? parsedIds : CODEBUDDY_FALLBACK_MODELS);
  for (const id of catalog.keys()) {
    mergedIds.add(id);
  }

  const providers: ModelProvider[] = [];
  for (const modelId of mergedIds) {
    const meta = catalog.get(modelId);
    const creditsLabel = meta?.credits ? String(meta.credits) : undefined;
    providers.push({
      id: `cb-${modelId}`,
      name: meta?.name || modelId,
      protocol: 'codebuddy-cli',
      url: 'cli://codebuddy',
      apiKey: '',
      model: modelId,
      command,
      creditsLabel,
      source: 'codebuddy-cli',
      supportsToolCall: true,
      supportsImages: false,
    });
  }

  return { cliFound, providers };
}

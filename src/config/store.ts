import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Buddy2Config, ModelProvider, UsageRecord } from '../types.ts';

export const BUDDY2_DIR = path.join(os.homedir(), '.buddy2');
export const CONFIG_PATH = path.join(BUDDY2_DIR, 'config.json');
export const USAGE_LOG_PATH = path.join(BUDDY2_DIR, 'usage.jsonl');

export function defaultConfig(): Buddy2Config {
  return {
    port: 3456,
    host: '127.0.0.1',
    localToken: 'sk-buddy2-local',
    activeProviderId: null,
    activeHaikuProviderId: null,
    fallbackProviderIds: [],
    providers: [],
  };
}

export function ensureBuddy2Dir(): void {
  fs.mkdirSync(BUDDY2_DIR, { recursive: true });
}

export function loadConfig(): Buddy2Config {
  if (!fs.existsSync(CONFIG_PATH)) {
    return defaultConfig();
  }
  const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  const parsed = JSON.parse(raw) as Partial<Buddy2Config>;
  return {
    ...defaultConfig(),
    ...parsed,
    providers: Array.isArray(parsed.providers) ? parsed.providers : [],
    fallbackProviderIds: Array.isArray(parsed.fallbackProviderIds) ? parsed.fallbackProviderIds : [],
  };
}

export function saveConfig(config: Buddy2Config): void {
  ensureBuddy2Dir();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

export function isWorkBuddySource(source?: string): boolean {
  if (!source) return false;
  return source === 'workbuddy-models.json' || source.endsWith(`${path.sep}models.json`) || source.endsWith('/models.json');
}

export function syncProvidersBySource(
  config: Buddy2Config,
  incoming: ModelProvider[],
  shouldPrune: (existing: ModelProvider) => boolean,
): { added: number; updated: number; removed: number } {
  const incomingById = new Map(incoming.map((p) => [p.id, p]));
  let added = 0;
  let updated = 0;
  let removed = 0;

  const nextProviders: ModelProvider[] = [];
  const seen = new Set<string>();

  for (const existing of config.providers) {
    if (incomingById.has(existing.id)) {
      nextProviders.push({ ...existing, ...incomingById.get(existing.id)! });
      seen.add(existing.id);
      updated++;
    } else if (shouldPrune(existing)) {
      removed++;
    } else {
      nextProviders.push(existing);
      seen.add(existing.id);
    }
  }

  for (const item of incoming) {
    if (!seen.has(item.id)) {
      nextProviders.push(item);
      added++;
    }
  }

  config.providers = nextProviders;
  const validIds = new Set(nextProviders.map((p) => p.id));
  if (config.activeProviderId && !validIds.has(config.activeProviderId)) {
    config.activeProviderId = nextProviders[0]?.id ?? null;
  }
  if (!config.activeProviderId && nextProviders.length > 0) {
    config.activeProviderId = nextProviders[0].id;
  }
  if (config.activeHaikuProviderId && !validIds.has(config.activeHaikuProviderId)) {
    config.activeHaikuProviderId = null;
  }

  return { added, updated, removed };
}

export function upsertProviders(config: Buddy2Config, incoming: ModelProvider[]): { added: number; updated: number } {
  let added = 0;
  let updated = 0;
  const byId = new Map(config.providers.map((p) => [p.id, p]));

  for (const item of incoming) {
    if (byId.has(item.id)) {
      byId.set(item.id, { ...byId.get(item.id)!, ...item });
      updated++;
    } else {
      byId.set(item.id, item);
      added++;
    }
  }

  config.providers = Array.from(byId.values());
  if (!config.activeProviderId && config.providers.length > 0) {
    config.activeProviderId = config.providers[0].id;
  }
  return { added, updated };
}

export function resolveProvider(config: Buddy2Config, id: string | null): ModelProvider | undefined {
  if (!id) return undefined;
  return config.providers.find((p) => p.id === id);
}

export function appendUsage(record: UsageRecord): void {
  try {
    ensureBuddy2Dir();
    fs.appendFileSync(USAGE_LOG_PATH, JSON.stringify(record) + '\n', 'utf8');
  } catch {
    // Non-fatal: usage logging must never break proxy responses.
  }
}

export function readUsageSummary(limit = 20): {
  totalRequests: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  recent: UsageRecord[];
} {
  if (!fs.existsSync(USAGE_LOG_PATH)) {
    return { totalRequests: 0, totalInputTokens: 0, totalOutputTokens: 0, recent: [] };
  }
  try {
    const lines = fs.readFileSync(USAGE_LOG_PATH, 'utf8').trim().split('\n').filter(Boolean);
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    const records: UsageRecord[] = [];
    for (const line of lines) {
      try {
        const rec = JSON.parse(line) as UsageRecord;
        totalInputTokens += rec.inputTokens || 0;
        totalOutputTokens += rec.outputTokens || 0;
        records.push(rec);
      } catch {
        // skip malformed line
      }
    }
    return {
      totalRequests: records.length,
      totalInputTokens,
      totalOutputTokens,
      recent: records.slice(-limit).reverse(),
    };
  } catch {
    return { totalRequests: 0, totalInputTokens: 0, totalOutputTokens: 0, recent: [] };
  }
}

export interface AgentModelStats {
  agent: string;
  providerId: string;
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  lastUsedAt: string;
}

export interface AgentStats {
  agent: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  models: string[];
}

export interface ModelStats {
  providerId: string;
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  agents: string[];
}

export const MAX_RECENT_LOGS = 3000;

export interface RecentPagination {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  maxCap: number;
}

export interface AnalyticsReport {
  totalRequests: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  byAgent: AgentStats[];
  byModel: ModelStats[];
  byAgentModel: AgentModelStats[];
  recent: UsageRecord[];
  recentPagination: RecentPagination;
}

export function readAnalytics(
  pageSize = 20,
  usageLogPath = USAGE_LOG_PATH,
  page = 1,
): AnalyticsReport {
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const safePage = Math.max(1, Math.floor(page));

  if (!fs.existsSync(usageLogPath)) {
    return {
      totalRequests: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalTokens: 0,
      byAgent: [],
      byModel: [],
      byAgentModel: [],
      recent: [],
      recentPagination: {
        page: 1,
        pageSize: safePageSize,
        totalItems: 0,
        totalPages: 1,
        maxCap: MAX_RECENT_LOGS,
      },
    };
  }

  const lines = fs.readFileSync(usageLogPath, 'utf8').trim().split('\n').filter(Boolean);
  const allRecords: UsageRecord[] = [];
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  const agentMap = new Map<string, { requests: number; input: number; output: number; models: Set<string> }>();
  const modelMap = new Map<string, { providerId: string; model: string; requests: number; input: number; output: number; agents: Set<string> }>();
  const pairMap = new Map<string, AgentModelStats>();

  for (const line of lines) {
    let rec: UsageRecord;
    try {
      rec = JSON.parse(line) as UsageRecord;
    } catch {
      continue;
    }
    const agent = rec.agent || 'unknown';
    const providerId = rec.providerId || 'unknown';
    const model = rec.model || 'unknown';
    const inp = rec.inputTokens || 0;
    const out = rec.outputTokens || 0;
    allRecords.push(rec);
    totalInputTokens += inp;
    totalOutputTokens += out;

    const aEntry = agentMap.get(agent) ?? { requests: 0, input: 0, output: 0, models: new Set<string>() };
    aEntry.requests++;
    aEntry.input += inp;
    aEntry.output += out;
    aEntry.models.add(model);
    agentMap.set(agent, aEntry);

    const mKey = `${providerId}::${model}`;
    const mEntry = modelMap.get(mKey) ?? { providerId, model, requests: 0, input: 0, output: 0, agents: new Set<string>() };
    mEntry.requests++;
    mEntry.input += inp;
    mEntry.output += out;
    mEntry.agents.add(agent);
    modelMap.set(mKey, mEntry);

    const pKey = `${agent}::${providerId}::${model}`;
    const pEntry = pairMap.get(pKey) ?? {
      agent,
      providerId,
      model,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      lastUsedAt: rec.timestamp || '',
    };
    pEntry.requests++;
    pEntry.inputTokens += inp;
    pEntry.outputTokens += out;
    pEntry.totalTokens += inp + out;
    if (rec.timestamp && rec.timestamp > pEntry.lastUsedAt) {
      pEntry.lastUsedAt = rec.timestamp;
    }
    pairMap.set(pKey, pEntry);
  }

  const byAgent: AgentStats[] = Array.from(agentMap.entries())
    .map(([agent, v]) => ({
      agent,
      requests: v.requests,
      inputTokens: v.input,
      outputTokens: v.output,
      totalTokens: v.input + v.output,
      models: Array.from(v.models),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const byModel: ModelStats[] = Array.from(modelMap.values())
    .map((v) => ({
      providerId: v.providerId,
      model: v.model,
      requests: v.requests,
      inputTokens: v.input,
      outputTokens: v.output,
      totalTokens: v.input + v.output,
      agents: Array.from(v.agents),
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const byAgentModel: AgentModelStats[] = Array.from(pairMap.values()).sort(
    (a, b) => b.totalTokens - a.totalTokens,
  );

  const cappedRecords = allRecords.slice(-MAX_RECENT_LOGS).reverse();
  const totalItems = cappedRecords.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const clampedPage = Math.min(safePage, totalPages);
  const start = (clampedPage - 1) * safePageSize;
  const recent = cappedRecords.slice(start, start + safePageSize);

  return {
    totalRequests: allRecords.length,
    totalInputTokens,
    totalOutputTokens,
    totalTokens: totalInputTokens + totalOutputTokens,
    byAgent,
    byModel,
    byAgentModel,
    recent,
    recentPagination: {
      page: clampedPage,
      pageSize: safePageSize,
      totalItems,
      totalPages,
      maxCap: MAX_RECENT_LOGS,
    },
  };
}

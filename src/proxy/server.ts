import http from 'node:http';
import { applyClaudeSettings, readClaudeSettingsStatus, restoreClaudeNativeSettings } from '../claude/settings.ts';
import {
  CodebuddyLoginManager,
  checkCodebuddyStatus,
  installCodebuddyCli,
} from '../config/codebuddy-auth.ts';
import { discoverCodebuddyCliModels } from '../config/codebuddy-cli.ts';
import {
  appendUsage,
  isWorkBuddySource,
  loadConfig,
  readAnalytics,
  readUsageSummary,
  resolveProvider,
  saveConfig,
  syncProvidersBySource,
  upsertProviders,
} from '../config/store.ts';
import { importFromWorkBuddy, normalizeChatCompletionsUrl } from '../config/workbuddy.ts';
import type { Buddy2Config, ModelProvider, UpstreamProtocol } from '../types.ts';
import { renderAnalyticsHtml } from '../web/analytics.ts';
import { renderConsoleHtml } from '../web/console.ts';
import { estimateAnthropicInputTokens } from './tokenizer.ts';
import { forwardToCodebuddyCli } from './codebuddy-runner.ts';
import {
  anthropicToOpenAIRequest,
  openAIToAnthropicResponse,
  streamOpenAIToAnthropic,
  type AnthropicRequest,
} from './translator.ts';

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function detectAgent(req: http.IncomingMessage, urlPath: string): string {
  const explicit = String(req.headers['x-buddy2-agent'] ?? '').trim();
  if (explicit) return explicit;
  const auth = String(req.headers['authorization'] ?? req.headers['x-api-key'] ?? '').toLowerCase();
  const ua = String(req.headers['user-agent'] ?? '').toLowerCase();
  for (const name of ['claude-code', 'claude', 'codex', 'opencode', 'cursor', 'gemini']) {
    if (auth.includes(name) || ua.includes(name)) {
      return name === 'claude' ? 'claude-code' : name;
    }
  }
  if (urlPath === '/v1/messages') return 'claude-code';
  if (urlPath === '/v1/chat/completions') return 'openai-client';
  return 'unknown-agent';
}

function pickProviderChain(config: Buddy2Config, requestedModel: string): ModelProvider[] {
  const isHaiku = requestedModel.toLowerCase().includes('haiku');
  const primaryId =
    isHaiku && config.activeHaikuProviderId ? config.activeHaikuProviderId : config.activeProviderId;

  const chain: ModelProvider[] = [];
  const seen = new Set<string>();

  for (const id of [primaryId, ...config.fallbackProviderIds]) {
    if (!id || seen.has(id)) continue;
    const found = resolveProvider(config, id);
    if (found) {
      seen.add(id);
      chain.push(found);
    }
  }
  return chain;
}

async function forwardToAnthropicUpstream(
  provider: ModelProvider,
  rawBody: Record<string, unknown>,
  res: http.ServerResponse,
): Promise<{ status: number; ok: boolean }> {
  const targetUrl = provider.url.endsWith('/v1/messages')
    ? provider.url
    : `${provider.url.replace(/\/+$/, '')}/v1/messages`;

  const upstream = await fetch(targetUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': provider.apiKey,
      Authorization: `Bearer ${provider.apiKey}`,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ ...rawBody, model: provider.model }),
  });

  if (upstream.status === 429 || upstream.status >= 500) {
    return { status: upstream.status, ok: false };
  }

  const contentType = upstream.headers.get('content-type') || 'application/json';
  res.writeHead(upstream.status, { 'Content-Type': contentType });
  if (upstream.body) {
    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  }
  res.end();
  return { status: upstream.status, ok: true };
}

async function forwardToOpenAIUpstream(
  provider: ModelProvider,
  anthropicReq: AnthropicRequest,
  agent: string,
  res: http.ServerResponse,
): Promise<{ status: number; ok: boolean }> {
  const targetModel =
    anthropicReq.model?.toLowerCase().includes('haiku') && provider.haikuModel
      ? provider.haikuModel
      : provider.model;

  const openAiBody = anthropicToOpenAIRequest(anthropicReq, targetModel);
  const upstream = await fetch(provider.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify(openAiBody),
  });

  if (upstream.status === 429 || upstream.status >= 500) {
    return { status: upstream.status, ok: false };
  }

  if (!upstream.ok) {
    const errText = await upstream.text();
    sendJson(res, upstream.status, {
      type: 'error',
      error: { type: 'api_error', message: errText },
    });
    return { status: upstream.status, ok: true };
  }

  if (anthropicReq.stream && upstream.body) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const writeSse = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const usage = await streamOpenAIToAnthropic(upstream.body, anthropicReq.model, writeSse);
    res.end();
    appendUsage({
      timestamp: new Date().toISOString(),
      agent,
      providerId: provider.id,
      model: targetModel,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      status: 200,
    });
    return { status: 200, ok: true };
  }

  const openAiJson = (await upstream.json()) as Record<string, unknown>;
  const anthropicJson = openAIToAnthropicResponse(openAiJson, anthropicReq.model);
  const usage = (anthropicJson.usage ?? {}) as { input_tokens?: number; output_tokens?: number };
  appendUsage({
    timestamp: new Date().toISOString(),
    agent,
    providerId: provider.id,
    model: targetModel,
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    status: 200,
  });
  sendJson(res, 200, anthropicJson);
  return { status: 200, ok: true };
}

const loginManager = new CodebuddyLoginManager();

export function createProxyServer(): http.Server {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const config = loadConfig();

    if (req.method === 'GET' && url.pathname === '/') {
      const html = renderConsoleHtml();
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
      });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/analytics') {
      const html = renderAnalyticsHtml();
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
      });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/analytics') {
      const rawPage = Number(url.searchParams.get('page') ?? 1);
      const rawSize = Number(url.searchParams.get('pageSize') ?? 20);
      const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
      const pageSize = [20, 50, 100].includes(rawSize) ? rawSize : 20;
      return sendJson(res, 200, readAnalytics(pageSize, undefined, page));
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      const { providers: wbProviders } = importFromWorkBuddy();
      const wbSync = syncProvidersBySource(config, wbProviders, (p) => isWorkBuddySource(p.source));
      if (wbSync.added > 0 || wbSync.removed > 0) {
        saveConfig(config);
      }
      const codebuddyStatus = checkCodebuddyStatus();
      const cbReady = codebuddyStatus.installed && codebuddyStatus.authenticated;
      const visibleProviders = config.providers.filter(
        (p) => p.protocol !== 'codebuddy-cli' || cbReady,
      );
      const maskedProviders = visibleProviders.map(({ apiKey: _k, ...rest }) => ({
        ...rest,
        hasApiKey: Boolean(_k),
      }));
      return sendJson(res, 200, {
        activeProviderId: config.activeProviderId,
        activeHaikuProviderId: config.activeHaikuProviderId,
        providers: maskedProviders,
        codebuddyStatus,
        claudeSettings: readClaudeSettingsStatus(config),
        usage: readUsageSummary(20),
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/codebuddy/install') {
      const result = await installCodebuddyCli();
      const codebuddyStatus = checkCodebuddyStatus();
      return sendJson(res, result.ok ? 200 : 500, { ...result, codebuddyStatus });
    }

    if (req.method === 'POST' && url.pathname === '/api/codebuddy/login') {
      const body = await readJsonBody(req);
      const methodId = typeof body.methodId === 'string' && body.methodId ? body.methodId : 'internal';
      const session = loginManager.startAcpLogin(methodId);
      return sendJson(res, 200, session);
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/codebuddy/login/')) {
      const sessionId = url.pathname.slice('/api/codebuddy/login/'.length);
      const session = loginManager.getView(sessionId);
      if (!session) return sendJson(res, 404, { error: 'Login session not found' });
      if (session.authenticated) {
        const { providers: wbProviders } = importFromWorkBuddy();
        const { providers: cbProviders } = discoverCodebuddyCliModels();
        upsertProviders(config, [...wbProviders, ...cbProviders]);
        saveConfig(config);
      }
      return sendJson(res, 200, session);
    }

    if (req.method === 'POST' && url.pathname === '/api/codebuddy/recheck') {
      const codebuddyStatus = checkCodebuddyStatus();
      let imported = { added: 0, updated: 0 };
      if (codebuddyStatus.installed && codebuddyStatus.authenticated) {
        const { providers: wbProviders } = importFromWorkBuddy();
        const { providers: cbProviders } = discoverCodebuddyCliModels();
        imported = upsertProviders(config, [...wbProviders, ...cbProviders]);
        saveConfig(config);
      }
      return sendJson(res, 200, { ok: true, codebuddyStatus, ...imported });
    }

    if (req.method === 'POST' && url.pathname === '/api/switch') {
      const body = await readJsonBody(req);
      const providerId = typeof body.providerId === 'string' ? body.providerId : '';
      if (!resolveProvider(config, providerId)) {
        return sendJson(res, 404, { error: `Provider not found: ${providerId}` });
      }
      config.activeProviderId = providerId;
      if (typeof body.haikuProviderId === 'string' && resolveProvider(config, body.haikuProviderId)) {
        config.activeHaikuProviderId = body.haikuProviderId;
      }
      saveConfig(config);
      return sendJson(res, 200, { ok: true, activeProviderId: config.activeProviderId });
    }

    if (req.method === 'POST' && url.pathname === '/api/claude/apply') {
      const applied = applyClaudeSettings(config);
      return sendJson(res, 200, { ok: true, ...applied, claudeSettings: readClaudeSettingsStatus(config) });
    }

    // "关闭 buddy-switch / 断开绑定": restore ~/.claude/settings.json to native Anthropic API
    // and mark desired=false so a later gateway start will not re-apply automatically.
    if (req.method === 'POST' && (url.pathname === '/api/claude/restore-native' || url.pathname === '/api/claude/restore')) {
      const restored = restoreClaudeNativeSettings({ reason: 'web-console:restore-native', desired: false });
      return sendJson(res, 200, { ok: true, ...restored, claudeSettings: readClaudeSettingsStatus(config) });
    }

    if (req.method === 'POST' && url.pathname === '/api/import') {
      const { providers: wbProviders } = importFromWorkBuddy();
      const { providers: cbProviders } = discoverCodebuddyCliModels();
      const { added, updated, removed } = syncProvidersBySource(
        config,
        [...wbProviders, ...cbProviders],
        (p) => isWorkBuddySource(p.source) || p.source === 'codebuddy-cli',
      );
      saveConfig(config);
      return sendJson(res, 200, { ok: true, added, updated, removed, total: config.providers.length });
    }

    if (req.method === 'POST' && url.pathname === '/api/providers') {
      const body = await readJsonBody(req);
      const id = String(body.id ?? '').trim();
      const urlStr = String(body.url ?? '').trim();
      const model = String(body.model ?? '').trim();
      const protocol = (String(body.protocol ?? 'openai') as UpstreamProtocol) || 'openai';
      if (!id || !urlStr || !model) {
        return sendJson(res, 400, { error: 'id, url, and model are required' });
      }
      const provider: ModelProvider = {
        id,
        name: String(body.name ?? id).trim(),
        protocol,
        url: protocol === 'openai' ? normalizeChatCompletionsUrl(urlStr) : urlStr.replace(/\/+$/, ''),
        apiKey: String(body.apiKey ?? '').trim(),
        model,
        source: 'web-console',
        supportsToolCall: true,
      };
      upsertProviders(config, [provider]);
      saveConfig(config);
      return sendJson(res, 200, { ok: true, id });
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        activeProviderId: config.activeProviderId,
        providerCount: config.providers.length,
      });
    }

    if (req.method === 'GET' && url.pathname === '/v1/models') {
      return sendJson(res, 200, {
        object: 'list',
        data: config.providers.map((p) => ({
          id: p.id,
          object: 'model',
          owned_by: p.source ?? 'buddy2',
          upstream_model: p.model,
        })),
      });
    }

    if (req.method === 'POST' && url.pathname === '/v1/messages/count_tokens') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { input_tokens: estimateAnthropicInputTokens(body) });
    }

    if (req.method === 'POST' && url.pathname === '/v1/messages') {
      const body = (await readJsonBody(req)) as unknown as AnthropicRequest;
      const chain = pickProviderChain(config, body.model ?? '');
      if (chain.length === 0) {
        return sendJson(res, 503, {
          type: 'error',
          error: {
            type: 'configuration_error',
            message: 'No active provider configured in buddy2. Run `buddy2 import-workbuddy` or `buddy2 switch`.',
          },
        });
      }

      const agent = detectAgent(req, url.pathname);
      let lastStatus = 502;

      for (const provider of chain) {
        try {
          let result: { status: number; ok: boolean };
          if (provider.protocol === 'codebuddy-cli') {
            const cliRes = await forwardToCodebuddyCli(provider, body, res);
            if (cliRes.ok) {
              appendUsage({
                timestamp: new Date().toISOString(),
                agent,
                providerId: provider.id,
                model: provider.model,
                inputTokens: cliRes.inputTokens,
                outputTokens: cliRes.outputTokens,
                status: cliRes.status,
              });
            }
            result = cliRes;
          } else if (provider.protocol === 'anthropic') {
            result = await forwardToAnthropicUpstream(provider, body as unknown as Record<string, unknown>, res);
          } else {
            result = await forwardToOpenAIUpstream(provider, body, agent, res);
          }

          lastStatus = result.status;
          if (result.ok || res.headersSent || res.writableEnded || res.destroyed) return;
        } catch (error) {
          // Once an upstream has started a response (especially an SSE stream),
          // failover is unsafe and a second write would crash the gateway with
          // ERR_HTTP_HEADERS_SENT. End only this client connection and keep the
          // proxy process alive.
          if (res.headersSent || res.writableEnded || res.destroyed) {
            if (!res.writableEnded) res.destroy(error instanceof Error ? error : undefined);
            return;
          }
          lastStatus = 502;
        }
      }

      if (res.headersSent || res.writableEnded || res.destroyed) return;
      return sendJson(res, lastStatus, {
        type: 'error',
        error: {
          type: 'upstream_error',
          message: `All providers in chain failed (last status ${lastStatus}).`,
        },
      });
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const body = await readJsonBody(req);
      const chain = pickProviderChain(config, String(body.model ?? ''));
      const provider = chain.find((p) => p.protocol === 'openai') ?? chain[0];
      if (!provider) {
        return sendJson(res, 503, { error: { message: 'No OpenAI-compatible provider configured.' } });
      }
      const upstream = await fetch(provider.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify({ ...body, model: provider.model }),
      });
      const contentType = upstream.headers.get('content-type') || 'application/json';
      res.writeHead(upstream.status, { 'Content-Type': contentType });
      if (upstream.body) {
        const reader = upstream.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(value);
        }
      }
      return res.end();
    }

    return sendJson(res, 404, { error: { message: `Route not found: ${req.method} ${url.pathname}` } });
  });
}

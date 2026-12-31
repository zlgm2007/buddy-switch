#!/usr/bin/env node
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  applyClaudeSettings,
  readClaudeSettingsStatus,
  reconcileClaudeOnStartup,
  restoreClaudeNativeSettings,
  runGuardian,
} from './claude/settings.ts';
import { inspectCcSwitch, repairCcSwitch } from './config/cc-switch.ts';
import {
  CONFIG_PATH,
  USAGE_LOG_PATH,
  isWorkBuddySource,
  loadConfig,
  resolveProvider,
  saveConfig,
  syncProvidersBySource,
  upsertProviders,
} from './config/store.ts';
import { discoverCodebuddyCliModels } from './config/codebuddy-cli.ts';
import { importFromWorkBuddy, normalizeChatCompletionsUrl } from './config/workbuddy.ts';
import { createProxyServer } from './proxy/server.ts';
import type { ModelProvider, UpstreamProtocol, UsageRecord } from './types.ts';

function printHelp(): void {
  console.log(`buddy2 - Local model gateway & cc-switch style switcher for Claude Code

Usage:
  buddy2 serve                          Start local proxy gateway (auto-restores Claude Code config on exit)
  buddy2 import-workbuddy [path]        Import custom models (models.json) + CodeBuddy CLI internal models
  buddy2 import-codebuddy [command]     Import CodeBuddy CLI internal models (e.g. hy4, deepseek-v4.1-flash)
  buddy2 add --id <id> --url <url> --key <key> --model <model> [--protocol openai|anthropic]
  buddy2 list                           List configured model providers
  buddy2 switch <providerId>            Switch active provider (and optional --haiku <id>)
  buddy2 claude-apply                   Configure ~/.claude/settings.json to use buddy2 proxy (captures native baseline)
  buddy2 native-restore [--keep-desired] [--reason <text>]
                                        Restore ~/.claude/settings.json to native Anthropic API; disables auto re-apply
  buddy2 claude-status                  Show Claude Code binding mode / baseline / last restore
  buddy2 cc-switch-check [--db <path>]  Inspect cc-switch DB for residual buddy-switch base_url / token
  buddy2 cc-switch-repair [--db <path>] [--apply]
                                        Back up cc-switch DB and clean residual buddy-switch env fields
  buddy2 status                         Show active provider, proxy endpoint, and usage summary
`);
}

function getFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function spawnGuardianWatchdog(): void {
  if (process.env.BUDDY2_NO_GUARDIAN === '1') return;
  try {
    const entry = fileURLToPath(import.meta.url);
    const child = spawn(process.execPath, [entry, '__guardian', '--parent', String(process.pid)], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
    });
    child.unref();
  } catch (error) {
    console.error(`[buddy2] guardian spawn failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function runServe(): void {
  const config = loadConfig();

  // Reconcile Claude Code settings with the lifecycle state before accepting traffic:
  // - desired=true  -> (re)apply (previous session was on, incl. crash/kill leftovers)
  // - desired=false but settings still point at us -> restore native (residual recovery)
  // - legacy install without state file but settings point at us -> adopt + capture baseline
  try {
    const reconcile = reconcileClaudeOnStartup(config);
    const extra = reconcile.restored
      ? ` restored=${reconcile.restored.restored} skipped=${reconcile.restored.skipped ?? '-'}`
      : '';
    console.log(`[buddy2] Claude Code reconcile: ${reconcile.action} (mode=${reconcile.mode}, desired=${reconcile.desired}${extra})`);
  } catch (error) {
    console.error(`[buddy2] Claude Code reconcile failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const server = createProxyServer();
  let listening = false;
  let shuttingDown = false;

  const finalize = (reason: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      const res = restoreClaudeNativeSettings({ reason });
      console.log(
        `[buddy2] shutdown (${reason}): claude settings restored=${res.restored} skipped=${res.skipped ?? '-'} mode=${res.modeAfter}`,
      );
    } catch (error) {
      console.error(`[buddy2] shutdown restore failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      server.close(() => process.exit(exitCode));
    } catch {
      process.exit(exitCode);
    }
    // Keep-alive / SSE connections may keep server.close() pending: force exit shortly after.
    const force = setTimeout(() => process.exit(exitCode), 400);
    force.unref?.();
  };

  process.on('SIGINT', () => finalize('signal:SIGINT'));
  process.on('SIGTERM', () => finalize('signal:SIGTERM'));
  process.on('SIGHUP', () => finalize('signal:SIGHUP'));
  process.on('uncaughtException', (error) => {
    console.error(`[buddy2] uncaughtException: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    finalize('uncaughtException', 1);
  });
  process.on('unhandledRejection', (error) => {
    console.error(`[buddy2] unhandledRejection: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    finalize('unhandledRejection', 1);
  });
  process.on('exit', (code) => {
    if (shuttingDown) return;
    try {
      restoreClaudeNativeSettings({ reason: `process-exit:${code}` });
    } catch {
      // best effort synchronous fallback
    }
  });

  server.on('error', (error) => {
    console.error(`[buddy2] server error: ${error instanceof Error ? error.message : String(error)}`);
    if (!listening) {
      try {
        const res = restoreClaudeNativeSettings({ reason: 'server-error' });
        console.error(`[buddy2] claude settings restored=${res.restored} skipped=${res.skipped ?? '-'} mode=${res.modeAfter}`);
      } catch {
        // ignore
      }
    }
    process.exit(1);
  });

  server.listen(config.port, config.host, () => {
    listening = true;
    console.log(`buddy2 gateway listening at http://${config.host}:${config.port}`);
    console.log(`Active provider: ${config.activeProviderId ?? '(none)'}`);
    console.log(`Config file: ${CONFIG_PATH}`);
  });

  // Crash / SIGKILL fallback: detached watchdog restores Claude Code settings if this process
  // disappears without running the graceful shutdown path above.
  spawnGuardianWatchdog();
}

function main(): void {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }

  if (cmd === 'serve') {
    runServe();
    return;
  }

  if (cmd === '__guardian') {
    const parentPid = Number(getFlag(args, '--parent'));
    if (!Number.isInteger(parentPid) || parentPid <= 0) {
      console.error('__guardian requires --parent <pid>');
      process.exit(1);
    }
    runGuardian(parentPid);
    return;
  }

  if (cmd === 'import-workbuddy') {
    const customPath = args[1];
    const { foundPaths, providers: wbProviders } = importFromWorkBuddy(customPath);
    const { cliFound, providers: cbProviders } = discoverCodebuddyCliModels();
    const allIncoming = [...wbProviders, ...cbProviders];

    const config = loadConfig();
    const { added, updated, removed } = syncProvidersBySource(
      config,
      allIncoming,
      (p) => isWorkBuddySource(p.source) || p.source === 'codebuddy-cli',
    );
    saveConfig(config);
    if (foundPaths.length > 0) console.log(`WorkBuddy models.json: ${foundPaths.join(', ')}`);
    console.log(`CodeBuddy CLI (${cliFound ? 'detected' : 'fallback list'}): ${cbProviders.length} internal models`);
    console.log(
      `Synced providers: ${added} added, ${updated} updated, ${removed} removed. Active: ${config.activeProviderId ?? '(none)'}`,
    );
    return;
  }

  if (cmd === 'import-codebuddy') {
    const command = args[1] || 'codebuddy';
    const { cliFound, providers } = discoverCodebuddyCliModels(command);
    const config = loadConfig();
    const { added, updated } = upsertProviders(config, providers);
    saveConfig(config);
    console.log(`CodeBuddy CLI (${cliFound ? 'detected' : 'fallback list'}): ${providers.length} models`);
    console.log(`Imported providers: ${added} added, ${updated} updated. Active: ${config.activeProviderId ?? '(none)'}`);
    return;
  }

  if (cmd === 'add') {
    const id = getFlag(args, '--id');
    const url = getFlag(args, '--url');
    const apiKey = getFlag(args, '--key') ?? '';
    const model = getFlag(args, '--model');
    const protocol = (getFlag(args, '--protocol') ?? 'openai') as UpstreamProtocol;

    if (!id || !url || !model) {
      console.error('Missing required flags: --id, --url, --model');
      process.exitCode = 1;
      return;
    }

    const config = loadConfig();
    const provider: ModelProvider = {
      id,
      name: getFlag(args, '--name') ?? id,
      protocol,
      url: protocol === 'openai' ? normalizeChatCompletionsUrl(url) : url.replace(/\/+$/, ''),
      apiKey,
      model,
      source: 'manual',
      supportsToolCall: true,
    };
    upsertProviders(config, [provider]);
    saveConfig(config);
    console.log(`Saved provider '${id}' (${protocol} -> ${provider.model}).`);
    return;
  }

  if (cmd === 'list') {
    const config = loadConfig();
    if (config.providers.length === 0) {
      console.log('No providers configured. Run `buddy2 import-workbuddy` or `buddy2 add ...`.');
      return;
    }
    for (const p of config.providers) {
      const marker = p.id === config.activeProviderId ? '*' : ' ';
      const credits = p.creditsLabel ? ` [${p.creditsLabel}]` : '';
      console.log(`${marker} ${p.id.padEnd(28)} [${p.protocol}] model=${p.model}${credits} (${p.source ?? 'manual'})`);
    }
    return;
  }

  if (cmd === 'switch') {
    const targetId = args[1];
    if (!targetId) {
      console.error('Usage: buddy2 switch <providerId> [--haiku <providerId>]');
      process.exitCode = 1;
      return;
    }
    const config = loadConfig();
    const found = resolveProvider(config, targetId);
    if (!found) {
      console.error(`Provider '${targetId}' not found. Run \`buddy2 list\` to see available IDs.`);
      process.exitCode = 1;
      return;
    }
    config.activeProviderId = found.id;
    const haikuId = getFlag(args, '--haiku');
    if (haikuId) {
      if (!resolveProvider(config, haikuId)) {
        console.error(`Haiku provider '${haikuId}' not found.`);
        process.exitCode = 1;
        return;
      }
      config.activeHaikuProviderId = haikuId;
    }
    saveConfig(config);
    console.log(`Switched active provider to '${found.id}' (model: ${found.model}).`);
    console.log('Running `buddy2 serve` instances will pick up this change automatically.');
    return;
  }

  if (cmd === 'claude-apply') {
    const config = loadConfig();
    const { settingsPath, backupPath, baselinePath, baselineSource, baselineExisted } = applyClaudeSettings(config);
    console.log(`Updated Claude Code settings: ${settingsPath}`);
    if (backupPath) console.log(`Backup created: ${backupPath}`);
    console.log(`Native baseline (${baselineSource}): ${baselinePath}${baselineExisted ? '' : ' (no pre-existing settings)'}`);
    console.log(`Proxy URL: http://${config.host}:${config.port}`);
    console.log('It will be restored automatically when the gateway exits (normal exit, SIGTERM/SIGINT, kill, crash).');
    return;
  }

  if (cmd === 'native-restore' || cmd === 'claude-restore') {
    const keepDesired = args.includes('--keep-desired');
    const reason = getFlag(args, '--reason') ?? 'cli:native-restore';
    const result = restoreClaudeNativeSettings({ reason, desired: keepDesired ? undefined : false });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (cmd === 'claude-status') {
    const config = loadConfig();
    console.log(JSON.stringify(readClaudeSettingsStatus(config), null, 2));
    return;
  }

  if (cmd === 'cc-switch-check') {
    const config = loadConfig();
    const dbPath = getFlag(args, '--db');
    const inspection = inspectCcSwitch(config, dbPath);
    console.log(JSON.stringify(inspection, null, 2));
    if (!inspection.available) process.exitCode = 1;
    return;
  }

  if (cmd === 'cc-switch-repair') {
    const config = loadConfig();
    const dbPath = getFlag(args, '--db');
    const apply = args.includes('--apply');
    const result = repairCcSwitch(config, { dbPath, apply });
    console.log(JSON.stringify(result, null, 2));
    if (!result.available || (apply && !result.applied && !result.clean)) process.exitCode = 1;
    return;
  }

  if (cmd === 'status') {
    const config = loadConfig();
    const active = resolveProvider(config, config.activeProviderId);
    console.log(`Gateway URL : http://${config.host}:${config.port}`);
    console.log(`Config File : ${CONFIG_PATH}`);
    console.log(`Providers   : ${config.providers.length}`);
    console.log(`Active      : ${active ? `${active.id} (${active.protocol} -> ${active.model})` : '(none)'}`);
    const claude = readClaudeSettingsStatus(config);
    console.log(`Claude Mode : ${claude.mode}${claude.baseUrl ? ` (${claude.baseUrl})` : ''} desired=${claude.desiredActive}`);

    if (fs.existsSync(USAGE_LOG_PATH)) {
      const lines = fs.readFileSync(USAGE_LOG_PATH, 'utf8').trim().split('\n').filter(Boolean);
      let input = 0;
      let output = 0;
      for (const line of lines) {
        try {
          const rec = JSON.parse(line) as UsageRecord;
          input += rec.inputTokens || 0;
          output += rec.outputTokens || 0;
        } catch {
          // ignore malformed line
        }
      }
      console.log(`Usage       : ${lines.length} requests, ${input} input tokens, ${output} output tokens`);
    }
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exitCode = 1;
}

main();

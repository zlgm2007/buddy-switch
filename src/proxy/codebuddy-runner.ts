import { dsmlCalls, validateCall } from './tool-protocol.ts';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import type http from 'node:http';
import type { ModelProvider } from '../types.ts';
import { estimateTextTokens } from './tokenizer.ts';
import type { AnthropicContentBlock, AnthropicRequest } from './translator.ts';

const TOOL_TAG_OPEN = '<buddy2_tool_call>';
const TOOL_TAG_CLOSE = '</buddy2_tool_call>';

function flattenContent(content: string | AnthropicContentBlock[], depth = 0): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  if (depth >= 32) return '[nested content omitted: depth limit]';

  const parts: string[] = [];
  for (const b of content) {
    if (b.type === 'thinking' || b.type === 'redacted_thinking') continue;
    if (b.type === 'text' && b.text) {
      parts.push(b.text);
    } else if (b.type === 'tool_use' && b.name) {
      parts.push(
        `[Tool Call id=${b.id ?? ''}] ${TOOL_TAG_OPEN}${JSON.stringify({ name: b.name, input: b.input ?? {} })}${TOOL_TAG_CLOSE}`,
      );
    } else if (b.type === 'tool_result' && b.tool_use_id) {
      const inner = typeof b.content === 'string' ? b.content : flattenContent(b.content ?? [], depth + 1);
      parts.push(`[Tool Result for ${b.tool_use_id}]:\n${inner}`);
    }
  }
  return parts.join('\n');
}

export function buildCodebuddyPrompt(req: AnthropicRequest): string {
  const sections: string[] = [];

  const sys =
    typeof req.system === 'string'
      ? req.system
      : Array.isArray(req.system)
        ? flattenContent(req.system)
        : '';
  if (sys.trim()) {
    sections.push(`<system>\n${sys.trim()}\n</system>`);
  }

  if (Array.isArray(req.tools) && req.tools.length > 0) {
    const toolDefs = req.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      input_schema: t.input_schema ?? {},
    }));
    sections.push(
      `<available_tools>\n` +
        `You do NOT have built-in tools enabled in this session. If you need to invoke any of the following tools, output one or more blocks using this exact XML tag format and then STOP:\n` +
        `${TOOL_TAG_OPEN}{"name":"<tool_name>","input":{...}}${TOOL_TAG_CLOSE}\n` +
        `Tools schema:\n${JSON.stringify(toolDefs)}\n` +
        `</available_tools>`,
    );
  }

  const turns: string[] = [];
  for (const msg of req.messages ?? []) {
    const text = flattenContent(msg.content);
    if (!text.trim()) continue;
    turns.push(`[${msg.role.toUpperCase()}]:\n${text}`);
  }
  sections.push(turns.join('\n\n'));

  return sections.join('\n\n');
}

export function parseCodebuddyOutputBlocks(text: string, req?: AnthropicRequest): {
  content: Array<Record<string, unknown>>;
  stopReason: 'end_turn' | 'tool_use';
} {
  const content: Array<Record<string, unknown>> = [];
  const raw = text.trim();
  if (/^<[｜|]+DSML/.test(raw)) {
    if (!req) throw new Error('Missing tool definitions');
    for (const call of dsmlCalls(raw)) {
      validateCall(req, call.name, call.input);
      content.push({ type:'tool_use', id:'toolu_' + crypto.randomUUID().replace(/-/g,'').slice(0,16), ...call });
    }
    return {content, stopReason:'tool_use'};
  }
  if (raw.includes('```') && raw.includes(TOOL_TAG_OPEN)) return {content:[{type:'text',text}],stopReason:'end_turn'};
  let remaining = text;
  let hasToolUse = false;

  while (true) {
    const startIdx = remaining.indexOf(TOOL_TAG_OPEN);
    if (startIdx === -1) break;
    const endIdx = remaining.indexOf(TOOL_TAG_CLOSE, startIdx + TOOL_TAG_OPEN.length);
    if (endIdx === -1) {
      if (req) throw new Error('Incomplete tool call');
      break;
    }

    const before = remaining.slice(0, startIdx).trim();
    if (before) {
      content.push({ type: 'text', text: before });
    }

    const jsonStr = remaining.slice(startIdx + TOOL_TAG_OPEN.length, endIdx).trim();
    try {
      const parsed = JSON.parse(jsonStr) as { name?: string; input?: Record<string, unknown> };
      if (req && !parsed.name) throw new Error('Missing tool name');
      if (parsed.name) {
        hasToolUse = true;
        content.push({
          type: 'tool_use',
          id: `toolu_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
          name: parsed.name,
          input: parsed.input ?? {},
        });
      }
    } catch {
      if (req) throw new Error('Malformed tool call');
      content.push({ type: 'text', text: remaining.slice(startIdx, endIdx + TOOL_TAG_CLOSE.length) });
    }

    remaining = remaining.slice(endIdx + TOOL_TAG_CLOSE.length);
  }

  const tail = remaining.trim();
  if (tail) {
    content.push({ type: 'text', text: tail });
  }
  if (content.length === 0) {
    content.push({ type: 'text', text: '' });
  }

  if (req) for (const block of content) {
    if (block.type === 'tool_use') validateCall(req, block.name, block.input);
  }
  return {
    content,
    stopReason: hasToolUse ? 'tool_use' : 'end_turn',
  };
}

function cleanCliEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (process.env.BUDDY2_KEEP_PROXY !== '1') {
    delete env.HTTP_PROXY;
    delete env.HTTPS_PROXY;
    delete env.http_proxy;
    delete env.https_proxy;
    delete env.ALL_PROXY;
    delete env.all_proxy;
  }
  return env;
}

export async function forwardToCodebuddyCli(
  provider: ModelProvider,
  req: AnthropicRequest,
  res: http.ServerResponse,
): Promise<{ status: number; ok: boolean; inputTokens: number; outputTokens: number }> {
  const command = provider.command || 'codebuddy';
  const prompt = buildCodebuddyPrompt(req);
  const targetModel =
    req.model?.toLowerCase().includes('haiku') && provider.haikuModel ? provider.haikuModel : provider.model;

  const args = [
    '-p',
    '--input-format', 'text',
    '--output-format',
    'stream-json',
    '--verbose',
    '--tools',
    '',
    '--no-session-persistence',
    '--model',
    targetModel,
  ];

  const inputTokens = estimateTextTokens(prompt);

  return new Promise((resolve) => {
    const launch = () => spawn(command, args, { env: cleanCliEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let child: ReturnType<typeof launch>;
    try {
      child = launch();
    } catch {
      resolve({ status: 502, ok: false, inputTokens, outputTokens: 0 });
      return;
    }

    let stdoutBuf = '';
    let stderrBuf = '';
    let collectedText = '';
    let finalResult = '';
    let isError = false;

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const ev = JSON.parse(trimmed) as {
          type?: string;
          is_error?: boolean;
          result?: string;
          message?: { content?: string | AnthropicContentBlock[] };
        };
        if (ev.type === 'assistant' && ev.message?.content) {
          const text = flattenContent(ev.message.content);
          if (text) collectedText = text;
        } else if (ev.type === 'result') {
          if (ev.is_error) isError = true;
          if (typeof ev.result === 'string') finalResult = ev.result;
        }
      } catch {
        // ignore non-JSON debug lines
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) handleLine(line);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrBuf += chunk;
    });

    // Large argv can exhaust the Node startup stack on macOS.
    // Let the gateway own failover and error responses until output starts.
    let settled = false;
    const stop = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2000).unref();
    };
    const fail = (status: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      stop();
      resolve({ status, ok: false, inputTokens, outputTokens: 0 });
    };
    const timeout = setTimeout(() => fail(504), 180000);
    res.once('close', () => fail(499));
    child.once('error', () => fail(502));
    child.stdin.on('error', () => fail(502));
    child.stdin.end(prompt);

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (res.destroyed || res.writableEnded) {
        resolve({ status: 499, ok: false, inputTokens, outputTokens: 0 });
        return;
      }
      if (stdoutBuf.trim()) handleLine(stdoutBuf);

      const fullText = finalResult || collectedText;
      if (code !== 0 || isError) {
        const errMsg = fullText || stderrBuf.trim() || `codebuddy exited with code ${code}`;
        const status = /Authentication required|login/i.test(errMsg) ? 401 : 502;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'upstream_error', message: errMsg } }));
        resolve({ status, ok: status < 500, inputTokens, outputTokens: 0 });
        return;
      }

      let parsed;
      try {
        parsed = parseCodebuddyOutputBlocks(fullText, req);
        JSON.stringify(parsed);
      } catch {
        console.warn('[buddy2] invalid_tool_protocol');
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({type:'error',error:{type:'invalid_request_error',message:'invalid_tool_protocol: malformed or unauthorized tool call'}}));
        resolve({status:422,ok:false,inputTokens,outputTokens:0});
        return;
      }
      const { content, stopReason } = parsed;
      if (stopReason === 'tool_use') console.info('[buddy2] tool_use blocks=' + content.filter(b => b.type === 'tool_use').length);
      const outputTokens = estimateTextTokens(fullText);
      const messageId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;

      if (req.stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        const writeSse = (event: string, data: unknown) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        writeSse('message_start', {
          type: 'message_start',
          message: {
            id: messageId,
            type: 'message',
            role: 'assistant',
            model: req.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: inputTokens, output_tokens: 0 },
          },
        });

        content.forEach((block, idx) => {
          if (block.type === 'text') {
            writeSse('content_block_start', {
              type: 'content_block_start',
              index: idx,
              content_block: { type: 'text', text: '' },
            });
            writeSse('content_block_delta', {
              type: 'content_block_delta',
              index: idx,
              delta: { type: 'text_delta', text: block.text },
            });
          } else if (block.type === 'tool_use') {
            writeSse('content_block_start', {
              type: 'content_block_start',
              index: idx,
              content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
            });
            writeSse('content_block_delta', {
              type: 'content_block_delta',
              index: idx,
              delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input ?? {}) },
            });
          }
          writeSse('content_block_stop', { type: 'content_block_stop', index: idx });
        });

        writeSse('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: stopReason, stop_sequence: null },
          usage: { output_tokens: outputTokens },
        });
        writeSse('message_stop', { type: 'message_stop' });
        res.end();
      } else {
        const body = JSON.stringify({
          id: messageId,
          type: 'message',
          role: 'assistant',
          model: req.model,
          content,
          stop_reason: stopReason,
          stop_sequence: null,
          usage: { input_tokens: inputTokens, output_tokens: outputTokens },
        });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        });
        res.end(body);
      }

      resolve({ status: 200, ok: true, inputTokens, outputTokens });
    });
  });
}

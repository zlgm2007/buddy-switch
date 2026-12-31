import crypto from 'node:crypto';

export interface AnthropicContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string | AnthropicContentBlock[];
  source?: {
    type?: string;
    media_type?: string;
    data?: string;
  };
}

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

export interface AnthropicTool {
  name: string;
  description?: string;
  input_schema?: Record<string, unknown>;
}

export interface AnthropicRequest {
  model: string;
  messages: AnthropicMessage[];
  system?: string | AnthropicContentBlock[];
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  stream?: boolean;
  tools?: AnthropicTool[];
  tool_choice?: { type: string; name?: string };
}

export interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | Array<Record<string, unknown>> | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

function extractText(blocks: string | AnthropicContentBlock[] | undefined): string {
  if (!blocks) return '';
  if (typeof blocks === 'string') return blocks;
  return blocks
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text!)
    .join('\n');
}

export function anthropicToOpenAIRequest(
  req: AnthropicRequest,
  targetModel: string,
): Record<string, unknown> {
  const messages: OpenAIMessage[] = [];

  const systemText = extractText(req.system);
  if (systemText) {
    messages.push({ role: 'system', content: systemText });
  }

  for (const msg of req.messages ?? []) {
    if (typeof msg.content === 'string') {
      messages.push({ role: msg.role, content: msg.content });
      continue;
    }

    if (!Array.isArray(msg.content)) continue;

    if (msg.role === 'assistant') {
      const textParts: string[] = [];
      const toolCalls: NonNullable<OpenAIMessage['tool_calls']> = [];

      for (const block of msg.content) {
        // Strip thinking blocks: OpenAI-compatible upstreams reject client-side thinking history.
        if (block.type === 'thinking' || block.type === 'redacted_thinking') {
          continue;
        }
        if (block.type === 'text' && block.text) {
          textParts.push(block.text);
        } else if (block.type === 'tool_use' && block.id && block.name) {
          toolCalls.push({
            id: block.id,
            type: 'function',
            function: {
              name: block.name,
              arguments: JSON.stringify(block.input ?? {}),
            },
          });
        }
      }

      const outMsg: OpenAIMessage = {
        role: 'assistant',
        content: textParts.length > 0 ? textParts.join('\n') : null,
      };
      if (toolCalls.length > 0) {
        outMsg.tool_calls = toolCalls;
      }
      if (outMsg.content !== null || outMsg.tool_calls) {
        messages.push(outMsg);
      }
      continue;
    }

    // User messages may contain tool_result blocks that must become role:"tool" messages
    // placed before any subsequent user text/image parts.
    const toolResults: OpenAIMessage[] = [];
    const userParts: Array<Record<string, unknown>> = [];

    for (const block of msg.content) {
      if (block.type === 'tool_result' && block.tool_use_id) {
        const resultText =
          typeof block.content === 'string'
            ? block.content
            : Array.isArray(block.content)
              ? extractText(block.content)
              : '';
        toolResults.push({
          role: 'tool',
          tool_call_id: block.tool_use_id,
          content: resultText,
        });
      } else if (block.type === 'text' && block.text) {
        userParts.push({ type: 'text', text: block.text });
      } else if (block.type === 'image' && block.source?.type === 'base64' && block.source.data) {
        const mime = block.source.media_type || 'image/png';
        userParts.push({
          type: 'image_url',
          image_url: { url: `data:${mime};base64,${block.source.data}` },
        });
      }
    }

    for (const tr of toolResults) {
      messages.push(tr);
    }
    if (userParts.length === 1 && userParts[0].type === 'text') {
      messages.push({ role: 'user', content: userParts[0].text as string });
    } else if (userParts.length > 0) {
      messages.push({ role: 'user', content: userParts });
    }
  }

  const out: Record<string, unknown> = {
    model: targetModel,
    messages,
    stream: Boolean(req.stream),
  };

  if (req.stream) {
    out.stream_options = { include_usage: true };
  }
  if (typeof req.max_tokens === 'number') out.max_tokens = req.max_tokens;
  if (typeof req.temperature === 'number') out.temperature = req.temperature;
  if (typeof req.top_p === 'number') out.top_p = req.top_p;
  if (Array.isArray(req.stop_sequences) && req.stop_sequences.length > 0) {
    out.stop = req.stop_sequences;
  }

  if (Array.isArray(req.tools) && req.tools.length > 0) {
    out.tools = req.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description ?? '',
        parameters: t.input_schema ?? { type: 'object', properties: {} },
      },
    }));
  }

  if (req.tool_choice) {
    if (req.tool_choice.type === 'auto') out.tool_choice = 'auto';
    else if (req.tool_choice.type === 'any') out.tool_choice = 'required';
    else if (req.tool_choice.type === 'tool' && req.tool_choice.name) {
      out.tool_choice = { type: 'function', function: { name: req.tool_choice.name } };
    }
  }

  return out;
}

function mapFinishReason(reason: string | null | undefined): string {
  switch (reason) {
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'length':
      return 'max_tokens';
    case 'stop':
    default:
      return 'end_turn';
  }
}

export function openAIToAnthropicResponse(
  openAiResp: Record<string, unknown>,
  requestedModel: string,
): Record<string, unknown> {
  const choices = Array.isArray(openAiResp.choices) ? openAiResp.choices : [];
  const first = (choices[0] ?? {}) as Record<string, unknown>;
  const message = (first.message ?? {}) as Record<string, unknown>;
  const usage = (openAiResp.usage ?? {}) as Record<string, number>;

  const content: Array<Record<string, unknown>> = [];
  if (typeof message.content === 'string' && message.content.length > 0) {
    content.push({ type: 'text', text: message.content });
  }

  if (Array.isArray(message.tool_calls)) {
    for (const tc of message.tool_calls) {
      const fn = (tc.function ?? {}) as { name?: string; arguments?: string };
      let parsedInput: Record<string, unknown> = {};
      if (typeof fn.arguments === 'string' && fn.arguments.trim()) {
        try {
          parsedInput = JSON.parse(fn.arguments) as Record<string, unknown>;
        } catch {
          parsedInput = { raw: fn.arguments };
        }
      }
      content.push({
        type: 'tool_use',
        id: tc.id || `toolu_${crypto.randomUUID().slice(0, 12)}`,
        name: fn.name || 'unknown_tool',
        input: parsedInput,
      });
    }
  }

  if (content.length === 0) {
    content.push({ type: 'text', text: '' });
  }

  return {
    id: `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`,
    type: 'message',
    role: 'assistant',
    model: requestedModel,
    content,
    stop_reason: mapFinishReason(first.finish_reason as string | undefined),
    stop_sequence: null,
    usage: {
      input_tokens: usage.prompt_tokens ?? 0,
      output_tokens: usage.completion_tokens ?? 0,
    },
  };
}

export async function streamOpenAIToAnthropic(
  stream: ReadableStream<Uint8Array>,
  requestedModel: string,
  writeSse: (event: string, data: unknown) => void,
): Promise<{ inputTokens: number; outputTokens: number }> {
  const messageId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
  writeSse('message_start', {
    type: 'message_start',
    message: {
      id: messageId,
      type: 'message',
      role: 'assistant',
      model: requestedModel,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });

  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let buffer = '';

  let nextBlockIndex = 0;
  let openTextBlockIndex: number | null = null;
  const openToolBlocks = new Map<number, { blockIndex: number; id: string; name: string }>();

  let finishReason: string | null = null;
  let inputTokens = 0;
  let outputTokens = 0;

  const closeTextBlockIfOpen = () => {
    if (openTextBlockIndex !== null) {
      writeSse('content_block_stop', {
        type: 'content_block_stop',
        index: openTextBlockIndex,
      });
      openTextBlockIndex = null;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;

      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(payload) as Record<string, unknown>;
      } catch {
        continue;
      }

      const usage = chunk.usage as Record<string, number> | undefined;
      if (usage) {
        if (typeof usage.prompt_tokens === 'number') inputTokens = usage.prompt_tokens;
        if (typeof usage.completion_tokens === 'number') outputTokens = usage.completion_tokens;
      }

      const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
      const choice = (choices[0] ?? {}) as Record<string, unknown>;
      if (typeof choice.finish_reason === 'string') {
        finishReason = choice.finish_reason;
      }

      const delta = (choice.delta ?? {}) as Record<string, unknown>;

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        if (openTextBlockIndex === null) {
          openTextBlockIndex = nextBlockIndex++;
          writeSse('content_block_start', {
            type: 'content_block_start',
            index: openTextBlockIndex,
            content_block: { type: 'text', text: '' },
          });
        }
        writeSse('content_block_delta', {
          type: 'content_block_delta',
          index: openTextBlockIndex,
          delta: { type: 'text_delta', text: delta.content },
        });
      }

      if (Array.isArray(delta.tool_calls)) {
        closeTextBlockIfOpen();
        for (const tc of delta.tool_calls as Array<Record<string, unknown>>) {
          const tcIndex = typeof tc.index === 'number' ? tc.index : 0;
          const fn = (tc.function ?? {}) as { name?: string; arguments?: string };

          let entry = openToolBlocks.get(tcIndex);
          if (!entry) {
            const blockIndex = nextBlockIndex++;
            const id = (typeof tc.id === 'string' && tc.id) || `toolu_${crypto.randomUUID().slice(0, 12)}`;
            const name = fn.name || 'unknown_tool';
            entry = { blockIndex, id, name };
            openToolBlocks.set(tcIndex, entry);

            writeSse('content_block_start', {
              type: 'content_block_start',
              index: blockIndex,
              content_block: { type: 'tool_use', id, name, input: {} },
            });
          }

          if (typeof fn.arguments === 'string' && fn.arguments.length > 0) {
            writeSse('content_block_delta', {
              type: 'content_block_delta',
              index: entry.blockIndex,
              delta: { type: 'input_json_delta', partial_json: fn.arguments },
            });
          }
        }
      }
    }
  }

  closeTextBlockIfOpen();
  for (const entry of openToolBlocks.values()) {
    writeSse('content_block_stop', {
      type: 'content_block_stop',
      index: entry.blockIndex,
    });
  }

  writeSse('message_delta', {
    type: 'message_delta',
    delta: {
      stop_reason: mapFinishReason(finishReason),
      stop_sequence: null,
    },
    usage: { output_tokens: outputTokens },
  });
  writeSse('message_stop', { type: 'message_stop' });

  return { inputTokens, outputTokens };
}

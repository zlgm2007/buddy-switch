/**
 * Lightweight token estimator for /v1/messages/count_tokens.
 * Approximates CJK (~1.5 chars/token) and ASCII (~4 chars/token) without heavy native deps.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjkCount++;
    }
  }
  const otherCount = text.length - cjkCount;
  return Math.max(1, Math.ceil(cjkCount / 1.5 + otherCount / 4));
}

export function estimateAnthropicInputTokens(body: Record<string, unknown>): number {
  let total = 0;
  if (typeof body.system === 'string') {
    total += estimateTextTokens(body.system);
  } else if (Array.isArray(body.system)) {
    for (const part of body.system) {
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        total += estimateTextTokens((part as { text: string }).text);
      }
    }
  }

  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      total += 4; // per-message framing overhead
      if (!msg || typeof msg !== 'object') continue;
      const content = (msg as { content?: unknown }).content;
      if (typeof content === 'string') {
        total += estimateTextTokens(content);
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (typeof b.text === 'string') total += estimateTextTokens(b.text);
          if (typeof b.content === 'string') total += estimateTextTokens(b.content);
          if (b.input !== undefined) total += estimateTextTokens(JSON.stringify(b.input));
        }
      }
    }
  }

  if (Array.isArray(body.tools)) {
    total += estimateTextTokens(JSON.stringify(body.tools));
  }

  return Math.max(1, total);
}

export type UpstreamProtocol = 'openai' | 'anthropic' | 'codebuddy-cli';

export interface ModelProvider {
  /** Unique identifier in buddy2, e.g. "workbuddy-deepseek" or "cb-hy4" */
  id: string;
  /** Human-readable display name */
  name: string;
  /** Upstream protocol format */
  protocol: UpstreamProtocol;
  /** Full chat/messages endpoint or base URL (unused for codebuddy-cli) */
  url: string;
  /** API key or bearer token (unused for codebuddy-cli) */
  apiKey: string;
  /** Target upstream model ID */
  model: string;
  /** Optional lightweight model ID for Haiku/background tasks */
  haikuModel?: string;
  /** Optional CLI binary path for codebuddy-cli */
  command?: string;
  /** Optional credit/promo label, e.g. "0.00x" or "限时免费" */
  creditsLabel?: string;
  /** Origin source, e.g. "workbuddy-models.json" or "codebuddy-cli" */
  source?: string;
  supportsToolCall?: boolean;
  supportsImages?: boolean;
}

export interface Buddy2Config {
  port: number;
  host: string;
  /** Local auth token expected by the proxy (optional if empty) */
  localToken: string;
  /** Active provider ID for primary requests */
  activeProviderId: string | null;
  /** Optional separate provider ID for background/Haiku requests */
  activeHaikuProviderId: string | null;
  /** Fallback provider IDs tried in order on 429/5xx */
  fallbackProviderIds: string[];
  providers: ModelProvider[];
}

export interface UsageRecord {
  timestamp: string;
  agent: string;
  providerId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  status: number;
}

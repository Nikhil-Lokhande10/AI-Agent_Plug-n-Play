export interface ChatModel {
  readonly provider: 'ollama' | 'openai_compat' | 'anthropic' | 'scripted';
  readonly model: string;
  complete(req: ChatRequest): Promise<ChatResult>;
}

export interface ChatRequest {
  system: string;
  /** `images`: base64 PNGs for a vision model (T5.04); only ever sent to a local model (computer-use-v1 §4). */
  messages: { role: 'user' | 'assistant'; content: string; images?: string[] }[];
  /** Structured output is mandatory in Milestone 1. */
  jsonSchema: { name: string; schema: object };
  /** 0 for planning. */
  temperature: number;
  /** 800 for planning. */
  maxOutputTokens: number;
  /** 60000 default. */
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ChatResult {
  text: string;
  /** Parsed `text`, or null if unparsable. */
  json: unknown | null;
  usage: { inputTokens: number; outputTokens: number };
  latencyMs: number;
  provider: string;
  model: string;
}

/** JSON.parse that returns null instead of throwing. */
export function parseJsonOrNull(text: string): unknown | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

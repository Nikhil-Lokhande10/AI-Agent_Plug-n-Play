import { WingmanError } from '@wingman/shared';
import type { FetchFn } from './http.js';
import { OllamaModel } from './ollama.js';
import { OpenAiCompatModel, type StructuredMode } from './openai-compat.js';
import { type Script, ScriptedModel } from './scripted.js';
import type { ChatModel } from './types.js';

export { defaultSleep, type FetchFn, RETRY_BACKOFF_MS, type SleepFn } from './http.js';
export { OllamaModel, type OllamaOptions } from './ollama.js';
export { OpenAiCompatModel, type OpenAiCompatOptions, type StructuredMode } from './openai-compat.js';
export {
  findPlannerTurn,
  type PlannerTurn,
  parsePlannerTurn,
  type Script,
  ScriptedModel,
  ScriptMissingError,
  scriptKey,
} from './scripted.js';
export type { ChatModel, ChatRequest, ChatResult } from './types.js';

export interface ChatModelConfig {
  provider: ChatModel['provider'];
  model: string;
  baseUrl: string;
  apiKey?: string | undefined;
  structured?: StructuredMode | undefined;
  /** Ollama only: skip the thinking step of a model that has one. */
  thinks?: boolean | undefined;
  script?: Script | undefined;
  fetch?: FetchFn | undefined;
}

export function createChatModel(cfg: ChatModelConfig): ChatModel {
  switch (cfg.provider) {
    case 'ollama':
      return new OllamaModel({ model: cfg.model, baseUrl: cfg.baseUrl, thinks: cfg.thinks, fetch: cfg.fetch });
    case 'openai_compat':
      return new OpenAiCompatModel({
        model: cfg.model,
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        structured: cfg.structured,
        fetch: cfg.fetch,
      });
    case 'anthropic':
      throw new WingmanError('CONFIG_INVALID', 'The anthropic provider is not available in Milestone 1');
    case 'scripted':
      if (cfg.script === undefined) throw new WingmanError('CONFIG_INVALID', 'The scripted provider needs a script');
      return new ScriptedModel(cfg.script);
  }
}

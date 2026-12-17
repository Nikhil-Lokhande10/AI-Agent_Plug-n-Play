import { type ChatModel, type ChatModelConfig, createChatModel } from '@wingman/llm';
import { type ModelInfo, WingmanError } from '@wingman/shared';

// The models a user may pick in the chat app. The list comes from the server (the configured allowlist, or what
// the local Ollama has installed); a request names one by id and anything not on the list is refused, so a
// request can never choose a host or an unapproved model. Every model shares the configured base URL, which keeps
// the locality checks (rule 14) unchanged.
interface OllamaTag {
  name?: unknown;
  details?: { parameter_size?: unknown };
  capabilities?: unknown;
}

export class ModelCatalog {
  readonly #made = new Map<string, ChatModel>();
  readonly #thinking = new Set<string>();
  constructor(
    private readonly cfg: ChatModelConfig,
    private readonly base: ChatModel,
    private readonly o: { allow: string[]; visionModel: string | null },
  ) {}

  async list(): Promise<ModelInfo[]> {
    const info = (id: string, size: string | null, vision: boolean): ModelInfo => ({
      id,
      size,
      vision: vision || id === this.o.visionModel,
      default: id === this.base.model,
    });
    const named = new Set([this.base.model, ...this.o.allow, ...(this.o.visionModel ? [this.o.visionModel] : [])]);
    if (this.base.provider !== 'ollama')
      return [...named].map((id) => info(id, null, this.base.provider === 'scripted'));
    let tags: OllamaTag[];
    try {
      const r = await (this.cfg.fetch ?? fetch)(`${this.cfg.baseUrl.replace(/\/+$/, '')}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      });
      tags = ((await r.json()) as { models?: OllamaTag[] }).models ?? [];
    } catch {
      throw new WingmanError('SOURCE_UNAVAILABLE', 'the model server is not reachable');
    }
    const list = tags.flatMap((t) => {
      const caps = Array.isArray(t.capabilities) ? t.capabilities : ['completion'];
      if (typeof t.name !== 'string' || !caps.includes('completion')) return [];
      if (this.o.allow.length > 0 && !named.has(t.name)) return [];
      if (caps.includes('thinking')) this.#thinking.add(t.name);
      const size = typeof t.details?.parameter_size === 'string' ? t.details.parameter_size : null;
      return [info(t.name, size, caps.includes('vision'))];
    });
    // The configured screen reader first: the chat app offers the first model that can see.
    return list.sort((a, b) => Number(b.id === this.o.visionModel) - Number(a.id === this.o.visionModel));
  }

  /** The model with this id, or a refusal when it is not on the list. */
  async get(id: string): Promise<ChatModel> {
    if (id === this.base.model) return this.base;
    if (!(await this.list()).some((m) => m.id === id))
      throw new WingmanError('INPUT_INVALID', 'that model is not available here');
    let m = this.#made.get(id);
    if (!m) {
      m =
        this.base.provider === 'scripted'
          ? this.base
          : createChatModel({ ...this.cfg, model: id, thinks: this.#thinking.has(id) });
      this.#made.set(id, m);
    }
    return m;
  }

  /** The model that reads the screen: the one asked for, the configured one, or the first that can see. */
  async vision(id?: string): Promise<ChatModel> {
    const able = (await this.list()).filter((m) => m.vision);
    const pick = id ?? this.o.visionModel ?? able[0]?.id;
    if (!pick || !able.some((m) => m.id === pick))
      throw id
        ? new WingmanError('INPUT_INVALID', 'that model cannot read the screen')
        : new WingmanError('CONFIG_INVALID', 'no vision model is installed');
    return this.get(pick);
  }
}

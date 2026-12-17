import { ScriptedModel } from '@wingman/llm';
import { describe, expect, it } from 'vitest';
import { ModelCatalog } from '../src/models.js';

// The models a user may pick: what the local Ollama has, or the configured allowlist. Never anything else.
const tags = {
  models: [
    { name: 'chat:7b', details: { parameter_size: '7.6B' }, capabilities: ['completion', 'tools'] },
    { name: 'eyes:4b', details: { parameter_size: '3.9B' }, capabilities: ['completion', 'vision'] },
    { name: 'embed:1b', details: {}, capabilities: ['embedding'] },
  ],
};
const base = Object.defineProperties(new ScriptedModel(new Map()), {
  provider: { value: 'ollama' },
  model: { value: 'chat:7b' },
});
const catalog = (allow: string[] = [], visionModel: string | null = null, fetchImpl?: typeof fetch) =>
  new ModelCatalog(
    {
      provider: 'ollama',
      model: 'chat:7b',
      baseUrl: 'http://127.0.0.1:11434/',
      fetch: fetchImpl ?? (async () => new Response(JSON.stringify(tags))),
    },
    base,
    { allow, visionModel },
  );

describe('ModelCatalog', () => {
  it('lists chat models with size and vision, default first-class, embeddings left out', async () => {
    expect(await catalog().list()).toEqual([
      { id: 'chat:7b', size: '7.6B', vision: false, default: true },
      { id: 'eyes:4b', size: '3.9B', vision: true, default: false },
    ]);
  });
  it('an allowlist limits the choice; the default always stays', async () => {
    expect((await catalog(['other:1b']).list()).map((m) => m.id)).toEqual(['chat:7b']);
    await expect(catalog(['other:1b']).get('eyes:4b')).rejects.toMatchObject({ code: 'INPUT_INVALID' });
  });
  it('gives the same model object per id and refuses unknown ids', async () => {
    const c = catalog();
    expect(await c.get('chat:7b')).toBe(base);
    expect(await c.get('eyes:4b')).toBe(await c.get('eyes:4b'));
    await expect(c.get('http://evil.example/model')).rejects.toMatchObject({ code: 'INPUT_INVALID' });
  });
  it('picks a model that can see; a blind one is refused', async () => {
    expect((await catalog().vision()).model).toBe('eyes:4b');
    await expect(catalog().vision('chat:7b')).rejects.toMatchObject({ code: 'INPUT_INVALID' });
  });
  it('the configured screen reader comes first', async () => {
    expect((await catalog([], 'eyes:4b').list())[0]?.id).toBe('eyes:4b');
  });
  it('an unreachable model server is a clear problem', async () => {
    const down = catalog([], null, async () => {
      throw new Error('ECONNREFUSED');
    });
    await expect(down.list()).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
  });
});

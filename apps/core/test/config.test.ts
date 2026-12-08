import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/index.js';

const base = {
  WINGMAN_DEV_MODE: 'true',
  WINGMAN_HTTP_HOST: '127.0.0.1',
  WINGMAN_CORE_DB_URL: 'postgres://u:p@localhost:5432/wingman_core',
  WINGMAN_LLM_PROVIDER: 'ollama',
  WINGMAN_LLM_MODEL: 'm',
};
const code = (env: Record<string, string | undefined>) => {
  try {
    loadConfig(env);
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

describe('loadConfig (02 §7.1 Config)', () => {
  it('accepts a dev config and resolves paths against the repo root', () => {
    const c = loadConfig(base);
    expect(c.port).toBe(8443);
    expect(c.packs).toEqual(['sql', 'charts']);
    expect(c.deployDir.replace(/\\/g, '/')).toMatch(/deploy\/dev$/);
    expect(c.storeQuestionText).toBe(true);
    expect(c.sourcePoolMax).toBe(5);
  });

  it('embed and map origins must be exact origins (they go into the CSP header)', () => {
    const c = loadConfig({
      ...base,
      WINGMAN_EMBED_ORIGINS: 'https://a.example, http://b.example:8080',
      WINGMAN_MAP_ORIGIN: 'https://tiles.example',
    });
    expect(c.ui).toEqual({
      embedOrigins: ['https://a.example', 'http://b.example:8080'],
      mapOrigin: 'https://tiles.example',
    });
    expect(loadConfig(base).ui).toEqual({ embedOrigins: [], mapOrigin: null });
    for (const bad of ['*', 'https://a.example/path', "https://a.example; script-src 'unsafe-inline'", 'javascript:x'])
      expect(code({ ...base, WINGMAN_EMBED_ORIGINS: bad })).toBe('CONFIG_INVALID');
    expect(code({ ...base, WINGMAN_MAP_ORIGIN: 'tiles.example' })).toBe('CONFIG_INVALID');
  });

  it('a missing model with a non-scripted provider → CONFIG_INVALID', () => {
    expect(code({ ...base, WINGMAN_LLM_MODEL: '' })).toBe('CONFIG_INVALID');
    expect(code({ ...base, WINGMAN_LLM_MODEL: '', WINGMAN_LLM_PROVIDER: 'scripted' })).toBe('ok');
  });

  it('dev identity on 0.0.0.0, outside dev mode, or in production → CONFIG_INVALID', () => {
    expect(code({ ...base, WINGMAN_HTTP_HOST: '0.0.0.0' })).toBe('CONFIG_INVALID');
    expect(code({ ...base, WINGMAN_DEV_MODE: 'false' })).toBe('CONFIG_INVALID');
    expect(code({ ...base, NODE_ENV: 'production' })).toBe('CONFIG_INVALID');
    expect(code({ ...base, WINGMAN_HTTP_HOST: '::1' })).toBe('ok');
    expect(code({ ...base, WINGMAN_HTTP_HOST: 'localhost' })).toBe('CONFIG_INVALID'); // 01 §17: 127.0.0.1 or ::1 only
  });

  it('WINGMAN_FIXED_NOW outside dev mode → CONFIG_INVALID; a bad value too', () => {
    expect(code({ ...base, WINGMAN_DEV_MODE: 'false', WINGMAN_FIXED_NOW: '2026-11-15T10:00:00+05:30' })).toBe(
      'CONFIG_INVALID',
    );
    expect(code({ ...base, WINGMAN_FIXED_NOW: 'yesterday' })).toBe('CONFIG_INVALID');
    expect(
      loadConfig({ ...base, WINGMAN_FIXED_NOW: '2026-11-15T10:00:00+05:30' })
        .clock.now()
        .toString(),
    ).toBe('2026-11-15T04:30:00Z');
  });

  it('rejects malformed values', () => {
    expect(code({ ...base, WINGMAN_CORE_DB_URL: 'mysql://x' })).toBe('CONFIG_INVALID');
    expect(code({ ...base, WINGMAN_HTTP_PORT: 'abc' })).toBe('CONFIG_INVALID');
    expect(code({ ...base, WINGMAN_SOURCE_POOL_MAX: '0' })).toBe('CONFIG_INVALID');
    expect(code({ ...base, WINGMAN_LLM_PROVIDER: 'gpt' })).toBe('CONFIG_INVALID');
  });
});

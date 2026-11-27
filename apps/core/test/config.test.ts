import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/index.js';

const base = {
  WINGMAN_DEV_MODE: 'true',
  WINGMAN_HTTP_HOST: '127.0.0.1',
  WINGMAN_CORE_DB_URL: 'postgres://u:p@localhost:5432/wingman_core',
  WINGMAN_DATA_DB_URL: 'postgres://u:p@localhost:5432/demo_ops',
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
    expect(c.semanticLayerPath.replace(/\\/g, '/')).toMatch(/deploy\/dev\/semantic\/demo-ops\.yaml$/);
    expect(c.storeQuestionText).toBe(true);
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
    expect(code({ ...base, WINGMAN_STATEMENT_TIMEOUT_MS: '50' })).toBe('CONFIG_INVALID');
    expect(code({ ...base, WINGMAN_HTTP_PORT: 'abc' })).toBe('CONFIG_INVALID');
    expect(code({ ...base, WINGMAN_LLM_PROVIDER: 'gpt' })).toBe('CONFIG_INVALID');
  });
});

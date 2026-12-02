import { describe, expect, test } from 'vitest';
import { assertModelAllowed, isLocalModelHost, parseLocalModelHosts } from '../src/model-locality.js';

describe('model-locality (11 §10.2)', () => {
  const hostCases: [string, boolean][] = [
    ['http://localhost:11434', true],
    ['http://127.0.0.1:11434', true],
    ['http://127.0.1.1:8080/v1', true],
    ['http://[::1]:11434', true],
    ['http://10.0.0.42:8000', true],
    ['http://172.16.0.5:11434', true],
    ['http://172.31.255.254:11434', true],
    ['http://192.168.1.50:11434', true],
    ['http://169.254.169.254:80', true],
    ['http://[fe80::1]:8000', true],
    ['http://host.docker.internal:11434', true],
    ['http://llm-box.local:11434', true],
    ['http://inference.corp.internal:8000', true],
    // Non-local / remote hosts
    ['https://api.openai.com/v1', false],
    ['https://api.anthropic.com/v1', false],
    ['http://172.32.0.1:11434', false],
    ['http://172.15.0.1:11434', false],
    ['http://8.8.8.8:8080', false],
    ['https://llm.local.evil.com', false],
    ['not-a-url', false],
  ];

  test.each(hostCases)('isLocalModelHost(%s) === %s', (url, expected) => {
    expect(isLocalModelHost(url)).toBe(expected);
  });

  test('WINGMAN_LOCAL_MODEL_HOSTS allows explicit corporate relay hosts', () => {
    const extra = parseLocalModelHosts('gpu-01.pdrl.lan, 100.64.0.5 ');
    expect(isLocalModelHost('http://gpu-01.pdrl.lan:11434', extra)).toBe(true);
    expect(isLocalModelHost('https://api.openai.com/v1', extra)).toBe(false);
  });

  test('assertModelAllowed throws REMOTE_MODEL_FORBIDDEN for remote hosts or anthropic when restricted', () => {
    expect(() =>
      assertModelAllowed({
        provider: 'openai_compat',
        baseUrl: 'https://api.openai.com/v1',
        allowRemoteModels: false,
      }),
    ).toThrow(/REMOTE_MODEL_FORBIDDEN|Refusing remote model/);

    expect(() =>
      assertModelAllowed({
        provider: 'anthropic',
        baseUrl: 'http://localhost:11434',
        allowRemoteModels: false,
      }),
    ).toThrow(/Refusing remote model/);

    expect(() =>
      assertModelAllowed({
        provider: 'openai_compat',
        baseUrl: 'https://api.openai.com/v1',
        allowRemoteModels: true,
        confidential: true,
      }),
    ).toThrow(/Refusing remote model/);

    expect(() =>
      assertModelAllowed({
        provider: 'scripted',
        baseUrl: 'https://api.openai.com/v1',
        allowRemoteModels: false,
      }),
    ).not.toThrow();

    expect(() =>
      assertModelAllowed({
        provider: 'openai_compat',
        baseUrl: 'https://api.openai.com/v1',
        allowRemoteModels: true,
        confidential: false,
      }),
    ).not.toThrow();
  });
});

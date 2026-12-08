import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { uiRoutes } from '../src/routes/ui.js';

// Serving the built chat app and console (T3.06/T3.12/T3.13).
function dist(name: string) {
  const d = mkdtempSync(join(tmpdir(), `wm-${name}-`));
  mkdirSync(join(d, 'assets'));
  writeFileSync(join(d, 'index.html'), `<!doctype html><title>${name}</title>`);
  writeFileSync(join(d, 'assets', 'app-1.js'), 'console.log(1)');
  return d;
}
const secret = mkdtempSync(join(tmpdir(), 'wm-secret-'));
writeFileSync(join(secret, 'secret.txt'), 'do not serve');

async function app(embedOrigins: string[] = []) {
  const a = Fastify();
  a.get('/runtime/v1/ping', async () => ({ ok: true }));
  uiRoutes(a, { embedOrigins, mapOrigin: 'https://tiles.example', webDir: dist('web'), consoleDir: dist('console') });
  await a.ready();
  return a;
}

describe('ui routes', () => {
  it('serves the chat app and its assets, with a strict CSP', async () => {
    const a = await app();
    const root = await a.inject('/');
    expect(root.statusCode).toBe(200);
    expect(root.body).toContain('<title>web</title>');
    expect(root.headers['cache-control']).toBe('no-cache');
    const csp = String(root.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("connect-src 'self' https://tiles.example");
    const js = await a.inject('/assets/app-1.js');
    expect(js.headers['content-type']).toContain('text/javascript');
    expect(js.headers['cache-control']).toContain('immutable');
    expect((await a.inject('/c/123')).statusCode).toBe(404);
  });

  it('frames only for configured embed origins; the console is never frameable', async () => {
    const a = await app(['https://host.example']);
    expect(String((await a.inject('/?embed=1')).headers['content-security-policy'])).toContain(
      'frame-ancestors https://host.example',
    );
    const c = await a.inject('/console/');
    expect(c.body).toContain('<title>console</title>');
    expect(String(c.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
    expect((await a.inject('/console')).headers.location).toBe('/console/');
  });

  it('never reads outside the dist folder and leaves API paths alone', async () => {
    const a = await app();
    for (const p of [
      '/../../secret.txt',
      '/%2e%2e/%2e%2e/secret.txt',
      '/..%5c..%5csecret.txt',
      '/console/../../x',
      '/%E0%A4%A',
    ])
      expect((await a.inject(p)).body).not.toContain('do not serve');
    expect((await a.inject('/runtime/v1/ping')).json()).toEqual({ ok: true });
    expect((await a.inject('/runtime/v1/nope')).statusCode).toBe(404);
    expect((await a.inject('/admin/v1/x')).statusCode).toBe(404);
  });
});

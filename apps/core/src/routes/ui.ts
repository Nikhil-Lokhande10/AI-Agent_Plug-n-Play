import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

// T3.06/T3.12/T3.13: serve the built chat app at / (and /?embed=1 for <wingman-widget>) and the admin console at
// /console/, when their dist folders exist. Only files found at start-up are served: a request path is a map key,
// never a file-system path; anything else is a 404 problem. frame-ancestors lists only the configured embed origins.
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  ico: 'image/x-icon',
  json: 'application/json',
  woff2: 'font/woff2',
  wasm: 'application/wasm',
};
const APPS = fileURLToPath(new URL('../../../', import.meta.url));

export interface UiOptions {
  /** Origins allowed to frame the chat app (`<wingman-widget>` hosts); none means it cannot be framed. */
  embedOrigins: string[];
  /** Map tile server origin (MapLibre style, tiles, glyphs). */
  mapOrigin: string | null;
  webDir?: string;
  consoleDir?: string;
}

function files(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(join(dir, 'index.html'))) return out;
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(relative(dir, p).split(sep).join('/'), p);
    }
  };
  walk(dir);
  return out;
}

export function uiRoutes(app: FastifyInstance, o: UiOptions) {
  const map = o.mapOrigin ? ` ${o.mapOrigin}` : '';
  const csp = (frameable: boolean) =>
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      `img-src 'self' data: blob:${map}`,
      `connect-src 'self'${map}`,
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'none'",
      `frame-ancestors ${frameable && o.embedOrigins.length ? o.embedOrigins.join(' ') : "'none'"}`,
    ].join('; ');

  const mount = (prefix: string, dir: string, frameable: boolean) => {
    const served = files(dir);
    if (served.size === 0) return;
    app.get(`${prefix}*`, async (req, reply) => {
      let path: string;
      try {
        path = decodeURIComponent((req.url.split('?')[0] ?? '').slice(prefix.length)) || 'index.html';
      } catch {
        return reply.callNotFound();
      }
      if (prefix === '/' && path === 'console') return reply.redirect('/console/');
      const file = served.get(path);
      if (!file) return reply.callNotFound(); // unknown paths keep their problem responses
      const ext = file.slice(file.lastIndexOf('.') + 1);
      reply
        .header('content-security-policy', csp(frameable))
        .header('x-content-type-options', 'nosniff')
        .header('referrer-policy', 'no-referrer')
        .header('cache-control', path.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
        .type(TYPES[ext] ?? 'application/octet-stream');
      return reply.send(readFileSync(file));
    });
  };
  mount('/console/', o.consoleDir ?? join(APPS, 'console', 'dist'), false);
  mount('/', o.webDir ?? join(APPS, 'web', 'dist'), true);
}

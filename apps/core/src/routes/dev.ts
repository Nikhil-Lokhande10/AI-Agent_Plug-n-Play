import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { problem } from '@wingman/shared';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../server.js';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const nm = (p: string) => here(`../../node_modules/${p}`);
// Resolves from both src/routes and dist/routes.
const PUBLIC = here('../../public/dev/');

/** The interpreter ships as ESM importing vega-util; rebind it to the vega UMD global so no eval is needed. */
function interpreterShim(): string {
  const src = readFileSync(nm('vega-interpreter/build/vega-interpreter.js'), 'utf8')
    .replace(/^import \{([^}]*)\} from 'vega-util';/m, 'const {$1} = vega;')
    .replace(
      /^export \{ expression as expressionInterpreter \};/m,
      'window.vegaInterpreter = { expressionInterpreter: expression };',
    );
  return `(() => {\n${src}\n})();\n`;
}

const VENDOR: Record<string, () => string> = {
  'vega.min.js': () => readFileSync(nm('vega/build/vega.min.js'), 'utf8'),
  'vega-lite.min.js': () => readFileSync(nm('vega-lite/build/vega-lite.min.js'), 'utf8'),
  'vega-embed.min.js': () => readFileSync(nm('vega-embed/build/vega-embed.min.js'), 'utf8'),
  'vega-interpreter.js': interpreterShim,
};

// Scripts only from 'self'; charts use the CSP-safe expression interpreter, so no 'unsafe-eval'.
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";

/** Dev mode only (01 §16.4): the playground page, its script, metadata, and a fixed list of vendor files. */
export function devRoutes(app: FastifyInstance, deps: Pick<AppDeps, 'sources' | 'tenants'>) {
  const cache = new Map<string, string>();
  const serve = (key: string, load: () => string) => cache.get(key) ?? cache.set(key, load()).get(key)!;
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/dev/')) reply.header('content-security-policy', CSP);
  });
  app.get('/dev/meta', async () => ({
    tenants: (deps.tenants ?? []).map((t) => ({
      slug: t.slug,
      name: t.name,
      locale: t.locale,
      source: t.source,
      examples: deps.sources.get(t.source)?.loaded?.layer.examples ?? [],
    })),
  }));
  app.get('/dev/playground', async (_req, reply) =>
    reply.type('text/html; charset=utf-8').send(serve('html', () => readFileSync(`${PUBLIC}playground.html`, 'utf8'))),
  );
  app.get('/dev/playground-render.js', async (_req, reply) =>
    reply
      .type('text/javascript; charset=utf-8')
      .send(serve('render', () => readFileSync(`${PUBLIC}playground-render.js`, 'utf8'))),
  );
  app.get('/dev/playground.js', async (_req, reply) =>
    reply
      .type('text/javascript; charset=utf-8')
      .send(serve('js', () => readFileSync(`${PUBLIC}playground.js`, 'utf8'))),
  );
  app.get<{ Params: { file: string } }>('/dev/vendor/:file', async (req, reply) => {
    const load = Object.hasOwn(VENDOR, req.params.file) ? VENDOR[req.params.file] : undefined;
    if (!load)
      return reply
        .code(404)
        .type('application/problem+json')
        .send(problem('INPUT_INVALID', 'not found', 404));
    return reply.type('text/javascript; charset=utf-8').send(serve(req.params.file, load));
  });
}

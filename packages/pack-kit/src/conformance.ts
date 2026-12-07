import { isDeepStrictEqual } from 'node:util';
import { invokeTool, type PackModule, packContext, type ToolContext, type ToolHandler } from './runtime.js';
import { validateManifest } from './validate.js';

export interface ConformanceFixture {
  tool: string;
  input: unknown;
}
export interface ConformanceCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

/**
 * 01 §5: the manifest validates; tool keys match; fixtures give schema-valid output;
 * pure tools are deterministic; no broker without permission; selfTest passes.
 */
export async function runConformance(
  packDir: string,
  opts: { module: PackModule; fixtures: ConformanceFixture[]; ctx: Omit<ToolContext, 'runId'> },
): Promise<{ ok: boolean; checks: ConformanceCheck[] }> {
  const checks: ConformanceCheck[] = [];
  const add = (name: string, ok: boolean, detail?: string) =>
    checks.push(detail === undefined || ok ? { name, ok } : { name, ok, detail });

  const v = validateManifest(packDir);
  add('manifest validates', v.ok, v.ok ? undefined : v.errors.map((e) => `${e.code} ${e.message}`).join('; '));
  if (!v.ok) return { ok: false, checks };

  const names = v.manifest.tools.map((t) => t.name).sort();
  const keys = Object.keys(opts.module.tools).sort();
  add('tool keys equal manifest tool names', isDeepStrictEqual(names, keys), `${keys} vs ${names}`);

  const hasConnection = v.manifest.permissions.connections.length > 0;
  const sawBroker: boolean[] = [];
  const sawExecutor: boolean[] = [];
  const spied: Record<string, ToolHandler> = {};
  for (const [k, h] of Object.entries(opts.module.tools))
    spied[k] = (input, ctx) => {
      sawBroker.push(ctx.broker !== undefined);
      sawExecutor.push(ctx.executor !== undefined);
      return h(input, ctx);
    };
  const pack = { manifest: v.manifest, schemas: v.schemas, module: { ...opts.module, tools: spied } };

  for (const [i, f] of opts.fixtures.entries()) {
    const ctx = { ...opts.ctx, runId: `conformance-${i}` };
    try {
      const out = await invokeTool(pack, f.tool, f.input, ctx);
      add(`fixture ${i} (${f.tool}) output is valid`, true);
      if (v.manifest.tools.find((t) => t.name === f.tool)?.cache.mode === 'pure') {
        const again = await invokeTool(pack, f.tool, f.input, ctx);
        add(`fixture ${i} (${f.tool}) is pure`, isDeepStrictEqual(out, again));
      }
    } catch (e) {
      add(`fixture ${i} (${f.tool}) output is valid`, false, (e as Error).message);
    }
  }
  if (!hasConnection)
    add(
      'no broker without a connection permission',
      sawBroker.every((b) => !b),
    );

  if (v.manifest.permissions.executor !== true)
    add(
      'no executor without the executor permission',
      sawExecutor.every((x) => !x),
    );

  try {
    const st = await opts.module.selfTest(packContext(v.manifest, opts.ctx));
    const failed = st.checks.filter((c) => !c.ok).map((c) => `${c.name}${c.detail ? `: ${c.detail}` : ''}`);
    add('selfTest ok', st.ok, failed.join('; '));
  } catch (e) {
    add('selfTest ok', false, (e as Error).message);
  }
  return { ok: checks.every((c) => c.ok), checks };
}

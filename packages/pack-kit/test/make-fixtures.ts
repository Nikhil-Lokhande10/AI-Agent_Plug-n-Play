import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A minimal valid manifest; each invalid fixture changes exactly one thing. */
export const validManifest = () => ({
  manifestVersion: 1,
  id: 'test.minimal',
  name: 'Minimal pack',
  version: '0.1.0',
  publisher: 'PDRL',
  description: 'A minimal pack used by the manifest validator tests.',
  engines: { core: '>=0.1.0 <1.0.0' },
  sku: 'edition:test',
  roles: ['visualizer'],
  tools: [
    {
      name: 'do_thing',
      description: 'Turns a dataset into a chart specification for display.',
      risk: 'read',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: { type: 'object' },
      cache: { mode: 'none', sideEffects: false },
      resultBlocks: ['text'],
    },
  ],
  permissions: { connections: [], egress: [] },
  configSchema: { type: 'object', properties: {}, additionalProperties: false },
  skills: [],
  selfTest: 'selfTest',
});

type M = ReturnType<typeof validManifest> & Record<string, unknown>;
const tool = (m: M) => m.tools[0] as Record<string, unknown>;

/** code → mutation of the valid manifest (and optional extra files). */
export const INVALID: Record<string, { mutate: (m: M) => void; files?: Record<string, string> }> = {
  MANIFEST_SCHEMA: { mutate: (m) => Object.assign(m, { unexpected: true }) },
  MANIFEST_ID_INVALID: { mutate: (m) => Object.assign(m, { id: 'NoDots' }) },
  MANIFEST_VERSION_INVALID: { mutate: (m) => Object.assign(m, { version: '1.0' }) },
  ENGINE_RANGE_INVALID: { mutate: (m) => Object.assign(m, { engines: { core: 'banana' } }) },
  ENGINE_INCOMPATIBLE: { mutate: (m) => Object.assign(m, { engines: { core: '>=2.0.0' } }) },
  TOOL_NAME_DUPLICATE: {
    mutate: (m) =>
      m.tools.push({ ...m.tools[0]!, description: 'A second tool with a different purpose entirely here.' }),
  },
  TOOL_SCHEMA_INVALID: { mutate: (m) => Object.assign(tool(m), { inputSchema: { $ref: 'schemas/missing.json' } }) },
  CACHE_SIDE_EFFECTS_CONFLICT: {
    mutate: (m) => Object.assign(tool(m), { risk: 'write', cache: { mode: 'pure', sideEffects: false } }),
  },
  CACHE_TTL_MISSING: { mutate: (m) => Object.assign(tool(m), { cache: { mode: 'ttl', sideEffects: false } }) },
  EGRESS_NOT_SUPPORTED: {
    mutate: (m) => Object.assign(m, { permissions: { connections: [], egress: ['https://x.example'] } }),
  },
  PATH_ESCAPE: { mutate: (m) => Object.assign(m, { skills: ['../outside/SKILL.md'] }) },
  SKILL_FILE_MISSING: { mutate: (m) => Object.assign(m, { skills: ['skills/none/SKILL.md'] }) },
  TOOL_OVERLAP: {
    mutate: (m) =>
      m.tools.push({
        ...m.tools[0]!,
        name: 'do_other',
        description: 'Turns a dataset into a chart specification for showing.',
      }),
  },
};

export function writeFixture(root: string, code: string): string {
  const dir = join(root, code);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'in.pdrl.agent'), { recursive: true });
  const m = validManifest() as M;
  INVALID[code]!.mutate(m);
  writeFileSync(join(dir, 'in.pdrl.agent', 'manifest.json'), JSON.stringify(m, null, 2));
  return dir;
}

// Regenerate with: pnpm exec tsx test/make-fixtures.ts
if (process.argv[1]?.endsWith('make-fixtures.ts')) {
  const root = join(import.meta.dirname, 'fixtures', 'invalid');
  for (const code of Object.keys(INVALID)) writeFixture(root, code);
  const valid = join(import.meta.dirname, 'fixtures', 'valid');
  mkdirSync(join(valid, 'in.pdrl.agent'), { recursive: true });
  writeFileSync(join(valid, 'in.pdrl.agent', 'manifest.json'), JSON.stringify(validManifest(), null, 2));
}

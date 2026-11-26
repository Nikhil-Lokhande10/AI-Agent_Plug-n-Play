import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatasetSchema, ToolResultSchema, toJsonSchema } from '@wingman/shared';
import { describe, expect, it } from 'vitest';
import { validateManifest, validatePackSet } from '../src/index.js';

const packs = join(import.meta.dirname, '..', '..', '..', 'packs');
const json = (p: string) => JSON.parse(readFileSync(join(packs, p), 'utf8'));

describe('the Milestone 1 manifests', () => {
  it('sql and charts validate, alone and as a set', () => {
    const sql = validateManifest(join(packs, 'sql'));
    const charts = validateManifest(join(packs, 'charts'));
    expect(sql.ok ? [] : sql.errors).toEqual([]);
    expect(charts.ok ? [] : charts.errors).toEqual([]);
    if (sql.ok && charts.ok) expect(validatePackSet([sql.manifest, charts.manifest])).toEqual([]);
  });

  it('pack schema files equal the TypeBox schemas in @wingman/shared', () => {
    expect(json('sql/schemas/tool-result.json')).toEqual(toJsonSchema(ToolResultSchema));
    expect(json('charts/schemas/tool-result.json')).toEqual(toJsonSchema(ToolResultSchema));
    expect(json('charts/schemas/dataset.json')).toEqual(toJsonSchema(DatasetSchema));
  });
});

// Regenerates the pack JSON Schema files from the TypeBox schemas in @wingman/shared.
// Run: pnpm gen:schemas (a pack-kit test fails when these files drift).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatasetSchema, ToolResultSchema, toJsonSchema } from '@wingman/shared';

const root = join(import.meta.dirname, '..');
const write = (p: string, s: unknown) => writeFileSync(join(root, p), `${JSON.stringify(s, null, 2)}\n`);
write('packs/sql/schemas/tool-result.json', toJsonSchema(ToolResultSchema));
write('packs/charts/schemas/tool-result.json', toJsonSchema(ToolResultSchema));
write('packs/charts/schemas/dataset.json', toJsonSchema(DatasetSchema));

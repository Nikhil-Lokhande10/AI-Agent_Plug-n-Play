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

// Calc pack (T3.02): tool inputs from the pack's own TypeBox schemas.
const calc = await import('../packs/calc/src/schemas.js');
write('packs/calc/schemas/tool-result.json', toJsonSchema(ToolResultSchema));
write('packs/calc/schemas/calculate.json', toJsonSchema(calc.CalculateInputSchema));
write('packs/calc/schemas/column-stats.json', toJsonSchema(calc.ColumnStatsInputSchema));
write('packs/calc/schemas/aggregate.json', toJsonSchema(calc.AggregateInputSchema));
write('packs/calc/schemas/pivot.json', toJsonSchema(calc.PivotInputSchema));
write('packs/calc/schemas/join.json', toJsonSchema(calc.JoinInputSchema));

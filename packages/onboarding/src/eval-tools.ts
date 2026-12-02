import type { SemanticLayer } from '@wingman/semantic';
import { stringify } from 'yaml';

export const EVAL_CSV_HEADER = 'question,tenant_slug,asked_by_role,what_a_correct_answer_shows,priority,notes';

function csvEscape(cell: string): string {
  if (/[",\n\r]/.test(cell)) return `"${cell.replace(/"/g, '""')}"`;
  return cell;
}

/** 12 §2.11: write questions.csv with header and three example rows from layer.examples. */
export function buildEvalTemplateCsv(layer: SemanticLayer, tenantSlug: string): string {
  const examples = layer.examples.slice(0, 3);
  const rows = examples.map((ex, i) =>
    [
      ex,
      tenantSlug,
      i === 0 ? 'operations manager' : i === 1 ? 'finance' : 'field supervisor',
      `TODO: describe expected metric/columns for "${ex}"`,
      'must',
      'generated from layer.examples; replace with real user question',
    ]
      .map(csvEscape)
      .join(','),
  );
  return `${[EVAL_CSV_HEADER, ...rows].join('\n')}\n`;
}

/** Parse RFC 4180 CSV into rows of string cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const input = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"' && input[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
  }
  return rows;
}

export interface ImportedEvalOptions {
  semanticLayer: string;
  semanticLayerVersion: string;
  clock: string;
  defaultTenant?: string;
}

/**
 * 12 §2.11: turn staff-filled CSV rows into golden items with origin: real, TODO request/sql,
 * reviewed: false, and 2:1 dev:holdout split matching Milestone 1.
 */
export function importEvalCsv(csvText: string, opts: ImportedEvalOptions): { yamlText: string; count: number } {
  const rows = parseCsv(csvText);
  if (rows.length < 2) {
    throw new Error('CSV must contain the header row and at least one question row');
  }
  const header = rows[0]!.map((h) => h.trim());
  const qIdx = header.indexOf('question');
  const tIdx = header.indexOf('tenant_slug');
  const pIdx = header.indexOf('priority');
  if (qIdx === -1) throw new Error('CSV is missing required "question" column');

  const items = rows.slice(1).map((cols, i) => {
    const question = (cols[qIdx] ?? '').trim();
    const tenant = (tIdx >= 0 ? cols[tIdx]?.trim() : '') || opts.defaultTenant || 'default';
    const priority = (pIdx >= 0 ? cols[pIdx]?.trim() : '') || 'must';
    return {
      id: `r-${i + 1}`,
      origin: 'real' as const,
      split: i % 3 === 2 ? ('holdout' as const) : ('dev' as const),
      tenant,
      category: priority,
      question,
      reviewed: false,
      expected: {
        outcome: 'answered' as const,
        ordered: false,
        request: 'TODO' as const,
        sql: 'TODO' as const,
      },
    };
  });

  const doc = {
    version: 1,
    clock: opts.clock,
    semanticLayer: opts.semanticLayer,
    semanticLayerVersion: opts.semanticLayerVersion,
    seedFingerprint: null,
    items,
  };
  return { yamlText: stringify(doc, { lineWidth: 0 }), count: items.length };
}

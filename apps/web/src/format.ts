import type { CellValue, Column } from './types.js';

const numberFormatters = new Map<string, Intl.NumberFormat>();
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

export function formatNumber(value: number, locale?: string, decimals?: number | null): string {
  const loc = locale && locale.length > 0 ? locale : undefined;
  const key = `${loc ?? 'default'}:${decimals ?? 'auto'}`;
  let fmt = numberFormatters.get(key);
  if (!fmt) {
    try {
      fmt = new Intl.NumberFormat(loc, {
        minimumFractionDigits: decimals ?? 0,
        maximumFractionDigits: decimals ?? 2,
      });
    } catch {
      fmt = new Intl.NumberFormat(undefined, {
        minimumFractionDigits: decimals ?? 0,
        maximumFractionDigits: decimals ?? 2,
      });
    }
    numberFormatters.set(key, fmt);
  }
  return fmt.format(value);
}

/** Formats an ISO-8601 instant string in the tenant locale without touching wall-clock constructors. */
export function formatInstant(iso: string, locale?: string): string {
  const epochMs = Date.parse(iso);
  if (Number.isNaN(epochMs)) return iso;
  const loc = locale && locale.length > 0 ? locale : undefined;
  const key = loc ?? 'default';
  let fmt = dateFormatters.get(key);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat(loc, { dateStyle: 'medium', timeStyle: 'short' });
    } catch {
      fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    }
    dateFormatters.set(key, fmt);
  }
  return fmt.format(epochMs);
}

export function formatCellValue(column: Column, raw: CellValue | boolean | undefined, locale?: string): string {
  if (raw === null || raw === undefined) return '—';
  if (column.valueLabels && Object.hasOwn(column.valueLabels, String(raw))) {
    return column.valueLabels[String(raw)] ?? String(raw);
  }
  if (typeof raw === 'number') return formatNumber(raw, locale, column.decimals);
  return String(raw);
}

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) && Number.isNaN(Number(value)) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

export function tableToCsv(columns: readonly Column[], rows: readonly (readonly CellValue[])[]): string {
  const header = columns.map((c) => escapeCsvCell(c.unit !== null ? `${c.label} (${c.unit})` : c.label)).join(',');
  const body = rows.map((row) =>
    columns
      .map((col, idx) => {
        const raw = row[idx];
        if (raw === null || raw === undefined) return '';
        if (col.valueLabels && Object.hasOwn(col.valueLabels, String(raw))) {
          return escapeCsvCell(col.valueLabels[String(raw)] ?? String(raw));
        }
        return escapeCsvCell(String(raw));
      })
      .join(','),
  );
  return [header, ...body].join('\r\n');
}

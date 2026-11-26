import { WingmanError } from '@wingman/shared';

const FORBIDDEN = new Set([
  'url',
  'href',
  'image',
  'expr',
  'signal',
  'signals',
  'calculate',
  'transform',
  'datasets',
  'usermeta',
  'params',
]);

function scan(value: unknown, underConfig: boolean): void {
  if (Array.isArray(value)) {
    for (const v of value) scan(v, underConfig);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN.has(k) || (underConfig && k === 'customFormatTypes'))
      throw new WingmanError('TOOL_OUTPUT_INVALID', `chart spec contains forbidden key "${k}"`);
    scan(v, underConfig || k === 'config');
  }
}

/** 01 §15: deep scan that rejects keys able to fetch, run expressions or carry data. */
export function assertSafeSpec(spec: unknown): void {
  scan(spec, false);
}

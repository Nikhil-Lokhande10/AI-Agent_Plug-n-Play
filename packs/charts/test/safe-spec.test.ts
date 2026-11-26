import { describe, expect, it } from 'vitest';
import { assertSafeSpec } from '../src/index.js';

const FORBIDDEN = [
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
];

const rejects = (spec: unknown) =>
  expect(() => assertSafeSpec(spec)).toThrow(expect.objectContaining({ code: 'TOOL_OUTPUT_INVALID' }));

describe('assertSafeSpec', () => {
  it.each(FORBIDDEN)('rejects "%s" at the top level, nested in objects and inside arrays', (key) => {
    rejects({ [key]: 1 });
    rejects({ encoding: { x: { axis: { [key]: 'x' } } } });
    rejects({ layer: [{ mark: 'bar' }, { encoding: [{ [key]: null }] }] });
    rejects([[{ [key]: {} }]]);
  });

  it('rejects customFormatTypes under config, at any depth', () => {
    rejects({ config: { customFormatTypes: true } });
    rejects({ layer: [{ config: { axis: { customFormatTypes: true } } }] });
  });

  it('allows customFormatTypes outside config and accepts plain specs', () => {
    expect(() => assertSafeSpec({ encoding: { x: { customFormatTypes: true } } })).not.toThrow();
    expect(() =>
      assertSafeSpec({ data: { name: 'dataset' }, mark: { type: 'bar' }, config: { axis: { grid: false } } }),
    ).not.toThrow();
  });
});

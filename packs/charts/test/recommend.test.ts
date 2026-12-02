import { describe, expect, it } from 'vitest';
import { assertSafeSpec, recommendChart, VEGA_LITE_SCHEMA } from '../src/index.js';
import { area, district, ds, hours, names, period, RULE_ROWS, utilisation } from './datasets.js';

const common = { $schema: VEGA_LITE_SCHEMA, data: { name: 'dataset' }, width: 'container' };
const hoursField = { field: 'flight_hours', type: 'quantitative', title: 'Flight hours (h)' };
const districtField = { field: 'district', type: 'nominal', title: 'District' };

describe('recommendChart: the 01 §15 rule table', () => {
  it('1 row, no dimension or period → none (the KPI shows it)', () => {
    expect(recommendChart(RULE_ROWS.kpi)).toBeNull();
  });

  it('period + 1 measure, ≥ 2 rows → line with points, x temporal period, y measure', () => {
    expect(recommendChart(RULE_ROWS.line)).toEqual({
      ...common,
      mark: { type: 'line', point: true },
      encoding: { x: { field: 'period', type: 'temporal', title: 'Month' }, y: hoursField },
    });
  });

  it('period + 1 measure with a single row → none', () => {
    expect(recommendChart(ds([period, hours], [['2026-10-01', 1]]))).toBeNull();
  });

  it('period + 1 dimension (≤ 6 distinct) + 1 measure → multi-line coloured by the dimension', () => {
    expect(recommendChart(RULE_ROWS.multiLine)).toEqual({
      ...common,
      mark: { type: 'line', point: true },
      encoding: { x: { field: 'period', type: 'temporal', title: 'Month' }, y: hoursField, color: districtField },
    });
  });

  it('period + 1 dimension (> 6 distinct) → none', () => {
    expect(recommendChart(RULE_ROWS.multiLineTooMany)).toBeNull();
  });

  it('1 dimension + 1 measure, ≤ 25 rows → horizontal bar sorted by measure desc', () => {
    expect(recommendChart(RULE_ROWS.bar)).toEqual({
      ...common,
      mark: { type: 'bar' },
      encoding: { y: { ...districtField, sort: '-x' }, x: hoursField },
    });
  });

  it('1 dimension + 1 measure, exactly 25 rows → bar; > 25 rows → none', () => {
    const rows = names(25).map((d, i) => [d, i]);
    const spec25 = recommendChart(ds([district, hours], rows));
    expect(spec25 && 'mark' in spec25 ? spec25.mark : null).toEqual({ type: 'bar' });
    expect(recommendChart(RULE_ROWS.barTooMany)).toBeNull();
  });

  it('2 dimensions + 1 measure, second ≤ 6 distinct → grouped bar with colour and xOffset', () => {
    const cropField = { field: 'crop', type: 'nominal', title: 'Crop' };
    expect(recommendChart(RULE_ROWS.grouped)).toEqual({
      ...common,
      mark: { type: 'bar' },
      encoding: { x: districtField, y: hoursField, color: cropField, xOffset: cropField },
    });
  });

  it('2 dimensions + 1 measure, second > 6 distinct → none', () => {
    const rows = names(7).map((c, i) => ['D1', c, i]);
    expect(recommendChart(ds([district, { ...district, key: 'crop', label: 'Crop' }, hours], rows))).toBeNull();
  });

  it('≥ 2 measures → none, with or without a period', () => {
    expect(recommendChart(RULE_ROWS.twoMeasures)).toBeNull();
    expect(
      recommendChart(
        ds(
          [period, hours, area],
          [
            ['2026-09-01', 1, 2],
            ['2026-10-01', 3, 4],
          ],
        ),
      ),
    ).toBeNull();
  });

  it('no rows → none', () => {
    expect(recommendChart(ds([district, hours], []))).toBeNull();
  });
});

describe('recommendChart: bar sorting', () => {
  const rows = [
    ['A', 1],
    ['B', 3],
  ];
  const ySort = (o: Parameters<typeof ds>[2]) => {
    const s = recommendChart(ds([district, hours], rows, o));
    return s && 'encoding' in s ? s.encoding.y?.sort : undefined;
  };

  it('defaults to measure desc, including an explicit desc metric order', () => {
    expect(ySort(null)).toBe('-x');
    expect(ySort({ by: 'metric', name: 'flight_hours', direction: 'desc' })).toBe('-x');
  });

  it('keeps the row order for an asc metric order', () => {
    expect(ySort({ by: 'metric', name: 'flight_hours', direction: 'asc' })).toBeNull();
  });

  it('keeps the row order for an order by the dimension, either direction', () => {
    expect(ySort({ by: 'dimension', name: 'district', direction: 'asc' })).toBeNull();
    expect(ySort({ by: 'dimension', name: 'district', direction: 'desc' })).toBeNull();
  });
});

describe('recommendChart: spec rules', () => {
  it('percent measures get format ".1f" and a "(%)" title suffix', () => {
    const spec = recommendChart(ds([district, utilisation], [['A', 81.25]]));
    if (!spec || !('encoding' in spec)) throw new Error('expected single-mark spec');
    expect(spec.encoding.x).toEqual({
      field: 'utilisation',
      type: 'quantitative',
      title: 'Utilisation (%)',
      axis: { format: '.1f' },
    });
  });

  it('axis titles are the column label plus its unit; unitless columns keep the bare label', () => {
    const spec = recommendChart(ds([district, area], [['A', 1]]));
    if (!spec || !('encoding' in spec)) throw new Error('expected single-mark spec');
    expect(spec.encoding.x?.title).toBe('Area sprayed (ha)');
    expect(spec.encoding.y?.title).toBe('District');
    expect(spec.encoding.x?.axis).toBeUndefined();
  });

  it('compare dataset with 1 dimension and <= 12 rows → grouped bar layer spec; > 12 → null', () => {
    const prev = { ...hours, key: 'flight_hours__previous', label: 'Flight hours (Sep 2026)' };
    const chg = { ...hours, key: 'flight_hours__change', label: 'Change', unit: '%', decimals: 1 };
    const spec = recommendChart(
      ds(
        [district, hours, prev, chg],
        [
          ['Nashik', 12, 10, 20],
          ['Pune', 8, 9, -11.1],
        ],
      ),
    );
    expect(spec && 'layer' in spec ? spec.layer.length : 0).toBe(2);
    expect(() => assertSafeSpec(spec)).not.toThrow();

    const tooMany = names(13).map((d, i) => [d, i + 1, i, 10]);
    expect(recommendChart(ds([district, hours, prev, chg], tooMany))).toBeNull();
    expect(recommendChart(ds([hours, prev, chg], [[12, 10, 20]]))).toBeNull();
  });

  const specs = Object.values(RULE_ROWS)
    .map(recommendChart)
    .filter((s) => s !== null);

  it('never embeds values, and every generated spec passes assertSafeSpec', () => {
    expect(specs.length).toBe(4);
    for (const s of specs) {
      expect(JSON.stringify(s)).not.toContain('"values"');
      expect(s.data).toEqual({ name: 'dataset' });
      expect(() => assertSafeSpec(s)).not.toThrow();
    }
  });
});

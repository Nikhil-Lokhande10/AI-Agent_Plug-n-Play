import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntimeClient } from '../src/api.js';
import { BlockRenderer } from '../src/blocks/BlockRenderer.js';
import { KpiBlockView } from '../src/blocks/KpiBlockView.js';
import { computeGeoJsonBounds, MapBlockView } from '../src/blocks/MapBlockView.js';
import { TableBlockView } from '../src/blocks/TableBlockView.js';
import { TextBlockView } from '../src/blocks/TextBlockView.js';
import { tableToCsv } from '../src/format.js';
import type { Column, GeoJsonFeatureCollection } from '../src/types.js';

afterEach(() => cleanup());

const COLUMNS: Column[] = [
  {
    key: 'region',
    label: 'Region',
    kind: 'dimension',
    dataType: 'string',
    unit: null,
    decimals: null,
    valueLabels: { N: 'North Region', S: 'South Region' },
  },
  {
    key: 'revenue',
    label: 'Revenue',
    kind: 'measure',
    dataType: 'number',
    unit: 'USD',
    decimals: 2,
  },
];

describe('T3.03 Visualize UI blocks', () => {
  it('sorts, paginates, formats valueLabels, shows truncation, and exports RFC 4180 CSV', async () => {
    const user = userEvent.setup();
    const rows = Array.from({ length: 12 }, (_, idx) => [idx % 2 === 0 ? 'N' : 'S', (idx + 1) * 100.5]);

    const csv = tableToCsv(COLUMNS, [
      ['N', 1200.5],
      ['=cmd()', -45],
    ]);
    expect(csv).toContain('Region,Revenue (USD)');
    expect(csv).toContain('North Region,1200.5');
    expect(csv).toContain("'=cmd(),-45");

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-csv');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    render(
      <TableBlockView
        datasetId="ds_sales"
        columns={COLUMNS}
        rows={rows}
        rowCount={50}
        truncated={true}
        locale="en-US"
      />,
    );

    expect(screen.getByText(/Showing 12 of 50 rows \(more rows exist than were returned\)/)).toBeTruthy();
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    expect(screen.getAllByText('North Region').length).toBeGreaterThan(0);

    // Sort by Revenue ascending -> descending
    const sortRevenue = screen.getByRole('button', { name: 'Sort by Revenue (USD)' });
    await user.click(sortRevenue); // ascending (100.50 first)
    await user.click(sortRevenue); // descending (1,206.00 first)
    const table = screen.getByRole('table');
    const bodyRows = within(table).getAllByRole('row').slice(1);
    expect(bodyRows[0]?.textContent).toContain('1,206');

    // Paginate to page 2
    await user.click(screen.getByRole('button', { name: 'Next table page' }));
    expect(screen.getByText('Page 2 of 2')).toBeTruthy();

    // CSV download triggers Blob creation & cleanup
    await user.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-csv');

    createObjectUrlSpy.mockRestore();
    revokeSpy.mockRestore();
  });

  it('renders KPI card with percent and percentage-point deltas and trend sparkline', () => {
    const { rerender } = render(
      <KpiBlockView
        label="Monthly Revenue"
        value={12345.67}
        unit="USD"
        formatted="$12,345.67"
        delta={{ previous: 11848.05, change: 4.2, changeKind: 'percent', previousLabel: 'Sep 2026' }}
        sparkline={[9800, 10400, 11848.05, 12345.67]}
        locale="en-US"
      />,
    );

    expect(screen.getByText('$12,345.67')).toBeTruthy();
    expect(screen.getByText('+4.2% vs Sep 2026')).toBeTruthy();
    expect(screen.getByRole('img', { name: /Trend sparkline for Monthly Revenue/ })).toBeTruthy();

    rerender(
      <KpiBlockView
        label="Completion Share"
        value={84.5}
        unit="%"
        formatted="84.5%"
        delta={{ previous: 85.8, change: -1.3, changeKind: 'points', previousLabel: 'Q2 2026' }}
        locale="en-US"
      />,
    );
    expect(screen.getByText('-1.3 pts vs Q2 2026')).toBeTruthy();
  });

  it('computes GeoJSON bounds and renders MapBlockView across points, tracks, and polygons', () => {
    const fc: GeoJsonFeatureCollection = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [10.0, 20.0] }, properties: { name: 'Depot A' } },
        {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [10.0, 20.0],
              [12.5, 21.5],
            ],
          },
        },
        {
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [9.5, 19.5],
                [13.0, 19.5],
                [13.0, 22.0],
                [9.5, 22.0],
                [9.5, 19.5],
              ],
            ],
          },
        },
      ],
    };

    expect(computeGeoJsonBounds(fc)).toEqual([9.5, 19.5, 13.0, 22.0]);

    render(<MapBlockView title="Service Coverage" geojson={fc} tileStyleUrl={null} />);
    expect(screen.getByText('Service Coverage')).toBeTruthy();
    expect(screen.getByText(/3 features \(1 points, 1 tracks, 1 polygons\) · Offline vector canvas/)).toBeTruthy();
  });

  it('renders safe Markdown without raw HTML or javascript: URLs, labels general answers, and keeps SQL placeholders', () => {
    const client = createRuntimeClient();
    const { container } = render(
      <div>
        <TextBlockView
          origin="general"
          text={'**Summary** <script>window.__xss = true</script> [bad](javascript:alert(1)) [ok](https://example.com)'}
        />
        <BlockRenderer
          block={{
            type: 'sql',
            dialect: 'postgresql',
            sql: 'SELECT count(*) FROM public.orders WHERE store_id = $1 AND created_at >= $2',
            params: [
              { position: 1, value: 'store_secret_42', note: 'store' },
              { position: 2, value: '2026-10-01T00:00:00Z', note: 'from' },
            ],
            explanation: 'Counts orders for the store since October.',
          }}
          datasets={new Map()}
          isRunning={false}
          onSelectOption={() => {}}
          client={client}
        />
        <BlockRenderer
          block={{ type: 'future_widget_v2', payload: 123 }}
          datasets={new Map()}
          isRunning={false}
          onSelectOption={() => {}}
          client={client}
        />
      </div>,
    );

    expect(screen.getByText('General answer — not from your data')).toBeTruthy();
    expect(container.querySelector('script')).toBeNull();
    const badLink = screen.getByText('bad');
    expect(badLink.getAttribute('href') ?? '').toBe('');
    expect(screen.getByRole('link', { name: 'ok' }).getAttribute('href')).toBe('https://example.com');

    // SQL text keeps $1 and $2 verbatim and never substitutes parameter values into the SQL string
    const sqlCode = container.querySelector('.wm-sql-box pre code');
    expect(sqlCode?.textContent).toContain('$1');
    expect(sqlCode?.textContent).not.toContain('store_secret_42');
    expect(screen.getByText(/Unsupported content type:/)).toBeTruthy();
  });
});

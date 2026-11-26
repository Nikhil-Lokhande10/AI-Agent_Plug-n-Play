import { abs, q, rel } from './helpers.js';

/** 01 §9.4: the 15 required compiler snapshots (names refer to the demo layer). */
export const CASES: Record<string, ReturnType<typeof q>> = {
  '01-single-count-last-month': q({ metrics: ['flight_count'], timeRange: rel('last_month') }),
  '02-flight-hours-by-district-last-month': q({
    metrics: ['flight_hours'],
    dimensions: ['district'],
    timeRange: rel('last_month'),
  }),
  '03-top5-pilots-by-hours': q({
    metrics: ['flight_hours'],
    dimensions: ['pilot_name'],
    timeRange: rel('this_year'),
    orderBy: { by: 'metric', name: 'flight_hours', direction: 'desc' },
    limit: 5,
  }),
  '04-spray-time-via-flights': q({ metrics: ['sprayed_area_ha'], timeRange: rel('last_quarter') }),
  '05-ratio-mixed-filters': q({ metrics: ['abort_rate_pct'], timeRange: rel('last_month') }),
  '06-ratio-no-filters': q({ metrics: ['litres_per_ha'], dimensions: ['chemical'], timeRange: rel('this_year') }),
  '07-two-metrics-shared-filter': q({
    metrics: ['flight_hours', 'flight_count'],
    dimensions: ['district'],
    timeRange: rel('this_month'),
  }),
  '08-two-metrics-different-filters': q({
    metrics: ['flight_count', 'aborted_flight_count'],
    timeRange: rel('this_year'),
  }),
  '09-month-grain-timestamptz': q({ metrics: ['litres_used'], timeGrain: 'month', timeRange: rel('this_year') }),
  '10-month-grain-date': q({ metrics: ['maintenance_cost_inr'], timeGrain: 'month', timeRange: rel('this_year') }),
  '11-two-hop-join': q({
    metrics: ['incident_count'],
    dimensions: ['incident_category'],
    filters: [{ dimension: 'drone_category', op: 'eq', values: ['agri'] }],
    timeRange: rel('this_year'),
  }),
  '12-in-and-not-in': q({
    metrics: ['flight_count'],
    filters: [
      { dimension: 'district', op: 'in', values: ['Nashik', 'Jalgaon'] },
      { dimension: 'mission_type', op: 'not_in', values: ['training'] },
    ],
    timeRange: abs('2026-10-01', '2026-10-31'),
  }),
  '13-non-time-metric': q({ metrics: ['active_drone_count'] }),
  '14-dimension-plus-grain': q({
    metrics: ['incident_count'],
    dimensions: ['incident_severity'],
    timeGrain: 'month',
    timeRange: rel('this_year'),
  }),
  '15-all-time': q({ metrics: ['flight_count'], dimensions: ['district'] }),
};

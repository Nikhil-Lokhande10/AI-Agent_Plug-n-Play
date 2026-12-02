import { describe, expect, test } from 'vitest';
import { ABBREVIATIONS, humanizeIdentifier, metricLabel, uniqueAlias } from '../src/labels.js';

describe('labels (12 §2.6)', () => {
  test('abbreviation table has at least 40 entries', () => {
    expect(Object.keys(ABBREVIATIONS).length).toBeGreaterThanOrEqual(40);
  });

  test('humanizeIdentifier splits snake_case and camelCase, expands abbreviations, and Title Cases', () => {
    expect(humanizeIdentifier('cust_addr')).toBe('Customer Address');
    expect(humanizeIdentifier('txnAmtUsd')).toBe('Transaction Amount Usd');
    expect(humanizeIdentifier('duration_min')).toBe('Duration Minutes');
    expect(humanizeIdentifier('dept_id')).toBe('Department ID');
    expect(humanizeIdentifier('qty')).toBe('Quantity');
  });

  test('metricLabel formats count, sum, avg, min, max, count_distinct', () => {
    expect(metricLabel('count', 'Payments')).toBe('Payments count');
    expect(metricLabel('sum', 'Payments', 'amt')).toBe('Amount');
    expect(metricLabel('avg', 'Payments', 'amt')).toBe('Average Amount');
    expect(metricLabel('min', 'Payments', 'amt')).toBe('Minimum Amount');
    expect(metricLabel('max', 'Payments', 'amt')).toBe('Maximum Amount');
    expect(metricLabel('count_distinct', 'Customers')).toBe('Unique Customers');
  });

  test('uniqueAlias generates unique short aliases from initials', () => {
    const used = new Set<string>();
    expect(uniqueAlias('order_items', used)).toBe('oi');
    expect(uniqueAlias('order_invoices', used)).toBe('oi2');
    expect(uniqueAlias('order_imports', used)).toBe('oi3');
  });
});

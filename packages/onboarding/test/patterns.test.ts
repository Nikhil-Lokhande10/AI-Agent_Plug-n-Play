import { describe, expect, test } from 'vitest';
import { classifyColumn, VALUE_PATTERNS } from '../src/patterns.js';

const PATTERN_CASES: Record<string, { pos: string[]; neg: string[] }> = {
  email: {
    pos: ['a@b.co', 'user.name+tag@example.com', 'ops_1@sub.domain.org'],
    neg: ['not-an-email', 'alice@localhost', 'alice @example.com'],
  },
  indian_mobile: {
    pos: ['9876543210', '+91-9876543210', '91 7012345678'],
    neg: ['5123456789', '987654321', '12345-67890'],
  },
  pan: {
    pos: ['ABCDE1234F', 'ZZZPK9999A', 'BGLPS0001Z'],
    neg: ['abcdE1234F', 'ABCD1234F', 'ABCDE12345'],
  },
  aadhaar: {
    pos: ['2345 6789 0123', '987654321012', '5000 0000 0001'],
    neg: ['1234 5678 9012', '023456789012', '2345-6789-0123'],
  },
  ifsc: {
    pos: ['HDFC0001234', 'SBIN0CORP01', 'ICIC0000001'],
    neg: ['HDFC1001234', 'hdfc0001234', 'HDFC00012'],
  },
  card_number: {
    pos: ['4111111111111', '4111111111111111', '1234567890123456789'],
    neg: ['4111-1111-1111-1111', '123456789012', '4111111111111a'],
  },
  passport_in: {
    pos: ['A1234567', 'Z9999999', 'K0000001'],
    neg: ['a1234567', 'AB123456', 'A12345678'],
  },
  ipv4: {
    pos: ['127.0.0.1', '192.168.1.254', '10.0.0.1'],
    neg: ['127.0.0', '192.168.1.a', '::1'],
  },
};

describe('value patterns (12 §2.5)', () => {
  test('every pattern matches >= 3 positives and rejects >= 3 negatives', () => {
    for (const p of VALUE_PATTERNS) {
      const cases = PATTERN_CASES[p.name];
      expect(cases, `missing cases for ${p.name}`).toBeDefined();
      expect(cases!.pos.length).toBeGreaterThanOrEqual(3);
      expect(cases!.neg.length).toBeGreaterThanOrEqual(3);
      for (const s of cases!.pos) expect(p.regex.test(s), `${p.name} should match ${s}`).toBe(true);
      for (const s of cases!.neg) expect(p.regex.test(s), `${p.name} should reject ${s}`).toBe(false);
    }
  });
});

describe('classifyColumn (12 §2.5)', () => {
  const baseProf = {
    nullFraction: 0,
    nonNullCount: 100,
    distinctCount: 10,
    distinctSampled: false,
    min: null,
    max: null,
    avgLength: 12,
    patternHits: {},
    sampleRowCount: 100,
    epochKind: null,
  };

  test('excludes by keyword, free-text name, unsupported SQL type, profile pattern >= 20%, and avgLength > 60', () => {
    expect(classifyColumn({ name: 'password_hash', dataType: 'text', sqlType: 'text' }, baseProf).classification).toBe(
      'excluded',
    );
    expect(classifyColumn({ name: 'notes', dataType: 'text', sqlType: 'text' }, baseProf).classification).toBe(
      'excluded',
    );
    expect(classifyColumn({ name: 'picture', dataType: 'bytea', sqlType: 'bytea' }).classification).toBe('excluded');
    expect(classifyColumn({ name: 'payload', dataType: 'jsonb', sqlType: 'jsonb' }).classification).toBe('excluded');
    expect(
      classifyColumn({ name: 'doc_code', dataType: 'text', sqlType: 'text' }, { ...baseProf, patternHits: { pan: 25 } })
        .classification,
    ).toBe('excluded');
    expect(
      classifyColumn({ name: 'summary', dataType: 'text', sqlType: 'text' }, { ...baseProf, avgLength: 75 })
        .classification,
    ).toBe('excluded');
  });

  test('marks sensitive by keyword, profile email/phone/ip >= 20%, high-cardinality text, or unprofiled text', () => {
    expect(classifyColumn({ name: 'first_name', dataType: 'text', sqlType: 'text' }, baseProf).classification).toBe(
      'sensitive',
    );
    expect(classifyColumn({ name: 'customer_email', dataType: 'text', sqlType: 'text' }, baseProf).classification).toBe(
      'sensitive',
    );
    expect(classifyColumn({ name: 'unprofiled_col', dataType: 'text', sqlType: 'text' }).classification).toBe(
      'sensitive',
    );
    expect(
      classifyColumn(
        { name: 'contact_ref', dataType: 'text', sqlType: 'text' },
        { ...baseProf, patternHits: { email: 30 } },
      ).classification,
    ).toBe('sensitive');
    expect(
      classifyColumn({ name: 'code', dataType: 'text', sqlType: 'text' }, { ...baseProf, distinctCount: 250 })
        .classification,
    ).toBe('sensitive');
  });

  test('classifies low-cardinality safe text/enum/boolean/code-int as open without short-token false positives', () => {
    expect(classifyColumn({ name: 'status', dataType: 'text', sqlType: 'text' }, baseProf).classification).toBe('open');
    expect(
      classifyColumn({ name: 'replacement_tier', dataType: 'text', sqlType: 'text' }, baseProf).classification,
    ).toBe('open');
    expect(classifyColumn({ name: 'rating', dataType: 'enum', sqlType: 'mpaa_rating' }, baseProf).classification).toBe(
      'open',
    );
    expect(
      classifyColumn({ name: 'activebool', dataType: 'boolean', sqlType: 'boolean' }, baseProf).classification,
    ).toBe('open');
    expect(
      classifyColumn({ name: 'status_code', dataType: 'integer', sqlType: 'integer' }, baseProf).classification,
    ).toBe('open');
  });
});

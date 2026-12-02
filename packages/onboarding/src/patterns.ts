import type { ClassifiedColumn, ColumnProfile, IntrospectedColumn } from './types.js';

export interface ValuePattern {
  name: string;
  /** Regex tested in Node and in PostgreSQL via `~`. */
  regex: RegExp;
  source: string;
  severity: 'excluded' | 'sensitive';
}

/** 12 §2.5 value patterns: counted on sampled text columns; counts only, never raw values. */
export const VALUE_PATTERNS: readonly ValuePattern[] = [
  {
    name: 'email',
    regex: /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
    source: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$',
    severity: 'sensitive',
  },
  {
    name: 'indian_mobile',
    regex: /^(\+?91[- ]?)?[6-9][0-9]{9}$/,
    source: '^(\\+?91[- ]?)?[6-9][0-9]{9}$',
    severity: 'sensitive',
  },
  {
    name: 'pan',
    regex: /^[A-Z]{5}[0-9]{4}[A-Z]$/,
    source: '^[A-Z]{5}[0-9]{4}[A-Z]$',
    severity: 'excluded',
  },
  {
    name: 'aadhaar',
    regex: /^[2-9][0-9]{3} ?[0-9]{4} ?[0-9]{4}$/,
    source: '^[2-9][0-9]{3} ?[0-9]{4} ?[0-9]{4}$',
    severity: 'excluded',
  },
  {
    name: 'ifsc',
    regex: /^[A-Z]{4}0[A-Z0-9]{6}$/,
    source: '^[A-Z]{4}0[A-Z0-9]{6}$',
    severity: 'excluded',
  },
  {
    name: 'card_number',
    regex: /^[0-9]{13,19}$/,
    source: '^[0-9]{13,19}$',
    severity: 'excluded',
  },
  {
    name: 'passport_in',
    regex: /^[A-Z][0-9]{7}$/,
    source: '^[A-Z][0-9]{7}$',
    severity: 'excluded',
  },
  {
    name: 'ipv4',
    regex: /^([0-9]{1,3}\.){3}[0-9]{1,3}$/,
    source: '^([0-9]{1,3}\\.){3}[0-9]{1,3}$',
    severity: 'sensitive',
  },
];

export const EXCLUDED_NAME_PARTS = [
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'api_key',
  'apikey',
  'hash',
  'salt',
  'otp',
  'pin',
  'cvv',
  'card_number',
  'cardno',
  'iban',
  'account_number',
  'acct_no',
  'ifsc',
  'aadhaar',
  'aadhar',
  'uid_no',
  'pan_no',
  'pan_number',
  'passport',
  'voter_id',
  'driving_licen',
  'dl_no',
  'ssn',
  'tax_id',
  'gstin',
  'dob',
  'date_of_birth',
  'birth',
  'religion',
  'caste',
  'ethnicity',
  'race',
  'gender',
  'sex',
  'sexual',
  'health',
  'diagnosis',
  'disability',
  'medical',
  'salary',
  'wage',
  'income',
  'signature',
  'photo',
  'picture',
  'image',
  'avatar',
  'biometric',
  'fingerprint',
  'face',
] as const;

/** Free-text columns treated as excluded prompt-injection/note channels (12 §2.5, §2.9). */
export const FREE_TEXT_NAME_PARTS = ['notes', 'note', 'remarks', 'remark', 'comments', 'comment'] as const;

export const SENSITIVE_NAME_PARTS = [
  'name',
  'first_name',
  'last_name',
  'full_name',
  'surname',
  'contact',
  'email',
  'mail',
  'phone',
  'mobile',
  'whatsapp',
  'address',
  'street',
  'pincode',
  'zip',
  'postcode',
  'lat',
  'lon',
  'lng',
  'latitude',
  'longitude',
  'location',
  'ip',
  'imei',
  'device_id',
  'mac',
  'username',
  'user_name',
  'login',
  'customer_name',
  'owner_name',
] as const;

export const UNSUPPORTED_DATA_TYPES = new Set([
  'bytea',
  'json',
  'jsonb',
  'xml',
  'ARRAY',
  'tsvector',
  'geometry',
  'USER-DEFINED',
]);

const CODE_INT_TOKENS = new Set([
  'status',
  'type',
  'kind',
  'category',
  'class',
  'level',
  'grade',
  'code',
  'flag',
  'active',
]);

const TEXT_TYPES = new Set(['text', 'character varying', 'character']);
const INT_TYPES = new Set(['smallint', 'integer', 'bigint']);

function splitTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Match column-name parts cleanly:
 * - multi-part or longer keywords (length >= 5) match case-insensitive substring on snake/camel-normalized name;
 * - short keywords (<= 4 chars like `ip`, `lat`, `mac`, `sex`, `pin`, `pwd`) require a whole token match
 *   so columns like `rating`, `replacement_cost`, or `ship_date` are not misclassified.
 */
export function matchNameParts(columnName: string, parts: readonly string[]): string | null {
  const snake = columnName
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  const tokens = splitTokens(columnName);
  for (const part of parts) {
    if (part.includes('_')) {
      if (snake === part || snake.includes(`_${part}`) || snake.includes(`${part}_`) || snake.includes(part))
        return part;
    } else if (part.length <= 4) {
      if (tokens.includes(part)) return part;
    } else if (snake.includes(part)) {
      return part;
    }
  }
  return null;
}

export function isTextType(dataType: string): boolean {
  return TEXT_TYPES.has(dataType);
}

export function isCodeLikeInteger(col: Pick<IntrospectedColumn, 'name' | 'dataType'>): boolean {
  if (!INT_TYPES.has(col.dataType)) return false;
  const lower = col.name.toLowerCase();
  if (lower.startsWith('is_') || lower.startsWith('has_')) return true;
  return splitTokens(col.name).some((t) => CODE_INT_TOKENS.has(t));
}

export function isPersonOrOrgName(columnName: string): boolean {
  return (
    matchNameParts(columnName, [
      'name',
      'first_name',
      'last_name',
      'full_name',
      'surname',
      'customer_name',
      'owner_name',
      'username',
      'user_name',
    ]) !== null
  );
}

/** 12 §2.5: sensitive-by-default column classifier. */
export function classifyColumn(
  col: Pick<IntrospectedColumn, 'name' | 'dataType' | 'sqlType'>,
  profile?: ColumnProfile,
): ClassifiedColumn {
  const reasons: string[] = [];

  const exPart = matchNameParts(col.name, EXCLUDED_NAME_PARTS);
  if (exPart) reasons.push(`name matches excluded keyword "${exPart}"`);
  if (UNSUPPORTED_DATA_TYPES.has(col.dataType) || col.sqlType.toLowerCase() === 'geometry') {
    reasons.push(`unsupported SQL type ${col.sqlType}`);
  }
  if (isTextType(col.dataType)) {
    const freeText = matchNameParts(col.name, FREE_TEXT_NAME_PARTS);
    if (freeText) reasons.push(`free-text column name "${freeText}"`);
    if (profile?.avgLength !== null && profile?.avgLength !== undefined && profile.avgLength > 60) {
      reasons.push(`average text length ${profile.avgLength.toFixed(1)} > 60`);
    }
  }
  if (profile && profile.sampleRowCount > 0) {
    const denom = profile.sampleRowCount;
    for (const pat of VALUE_PATTERNS) {
      if (pat.severity !== 'excluded') continue;
      const hits = profile.patternHits[pat.name] ?? 0;
      if (hits / denom >= 0.2) {
        reasons.push(`pattern ${pat.name} matched ${hits}/${denom} sampled rows (>= 20%)`);
      }
    }
  }
  if (reasons.length > 0) return { classification: 'excluded', reasons };

  const sensReasons: string[] = [];
  const sensPart = matchNameParts(col.name, SENSITIVE_NAME_PARTS);
  if (sensPart) sensReasons.push(`name matches sensitive keyword "${sensPart}"`);
  if (profile && profile.sampleRowCount > 0) {
    const denom = profile.sampleRowCount;
    for (const pat of VALUE_PATTERNS) {
      if (pat.severity !== 'sensitive') continue;
      const hits = profile.patternHits[pat.name] ?? 0;
      if (hits / denom >= 0.2) {
        sensReasons.push(`pattern ${pat.name} matched ${hits}/${denom} sampled rows (>= 20%)`);
      }
    }
  }
  if (isTextType(col.dataType)) {
    if (profile?.distinctCount !== null && profile?.distinctCount !== undefined) {
      if (profile.distinctCount > 200)
        sensReasons.push(`high-cardinality text (${profile.distinctCount} distinct > 200)`);
    } else if (sensReasons.length === 0) {
      sensReasons.push('default sensitive classification for unprofiled text column');
    }
  }
  if (sensReasons.length > 0) return { classification: 'sensitive', reasons: sensReasons };

  if (
    col.dataType === 'enum' ||
    col.dataType === 'boolean' ||
    (isTextType(col.dataType) &&
      profile?.distinctCount !== null &&
      profile?.distinctCount !== undefined &&
      profile.distinctCount <= 200) ||
    (isCodeLikeInteger(col) && (profile?.distinctCount ?? 0) <= 50)
  ) {
    return { classification: 'open', reasons: ['low-cardinality non-sensitive column'] };
  }

  return {
    classification: isTextType(col.dataType) ? 'sensitive' : 'open',
    reasons: [
      isTextType(col.dataType) ? 'text columns default to sensitive' : 'non-text column without sensitive markers',
    ],
  };
}

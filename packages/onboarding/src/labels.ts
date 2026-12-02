/** 12 §2.6: ≥ 40 deterministic identifier abbreviations for human-readable labels. */
export const ABBREVIATIONS: Readonly<Record<string, string>> = {
  acct: 'account',
  addr: 'address',
  amt: 'amount',
  approx: 'approximate',
  arr: 'arrival',
  attr: 'attribute',
  auth: 'authentication',
  avg: 'average',
  bal: 'balance',
  calc: 'calculated',
  cat: 'category',
  cfg: 'configuration',
  chg: 'charge',
  cnt: 'count',
  col: 'column',
  comm: 'commission',
  comp: 'company',
  conf: 'confirmed',
  conn: 'connection',
  curr: 'currency',
  cur: 'current',
  cust: 'customer',
  db: 'database',
  dep: 'departure',
  dept: 'department',
  desc: 'description',
  dest: 'destination',
  dev: 'device',
  diff: 'difference',
  dir: 'directory',
  disc: 'discount',
  dist: 'distance',
  div: 'division',
  doc: 'document',
  dt: 'date',
  dur: 'duration',
  eff: 'effective',
  emp: 'employee',
  env: 'environment',
  eq: 'equipment',
  err: 'error',
  est: 'estimated',
  evt: 'event',
  exp: 'expense',
  ext: 'extension',
  fac: 'facility',
  freq: 'frequency',
  gen: 'general',
  grp: 'group',
  hr: 'hour',
  hrs: 'hours',
  id: 'id',
  idx: 'index',
  img: 'image',
  info: 'information',
  init: 'initial',
  int: 'integer',
  inv: 'invoice',
  lang: 'language',
  lat: 'latitude',
  len: 'length',
  loc: 'location',
  lng: 'longitude',
  lon: 'longitude',
  lvl: 'level',
  maint: 'maintenance',
  max: 'maximum',
  mgr: 'manager',
  min: 'minute',
  mins: 'minutes',
  misc: 'miscellaneous',
  mob: 'mobile',
  mod: 'modified',
  mo: 'month',
  msg: 'message',
  nat: 'national',
  no: 'number',
  num: 'number',
  obj: 'object',
  op: 'operation',
  ops: 'operations',
  opt: 'option',
  ord: 'order',
  org: 'organisation',
  orig: 'original',
  param: 'parameter',
  pct: 'percent',
  per: 'period',
  perf: 'performance',
  pkg: 'package',
  pmt: 'payment',
  pos: 'position',
  prev: 'previous',
  pri: 'priority',
  prod: 'product',
  prof: 'profile',
  proj: 'project',
  qty: 'quantity',
  rec: 'record',
  ref: 'reference',
  reg: 'region',
  rel: 'release',
  rep: 'report',
  req: 'request',
  res: 'result',
  resp: 'response',
  ret: 'return',
  rev: 'revenue',
  rpt: 'report',
  sched: 'scheduled',
  sec: 'second',
  secs: 'seconds',
  sel: 'selected',
  seq: 'sequence',
  ser: 'serial',
  serv: 'service',
  sess: 'session',
  src: 'source',
  stat: 'status',
  std: 'standard',
  str: 'string',
  sub: 'subscription',
  svc: 'service',
  sys: 'system',
  tbl: 'table',
  tel: 'telephone',
  temp: 'temperature',
  tot: 'total',
  trn: 'transaction',
  txn: 'transaction',
  typ: 'type',
  usr: 'user',
  val: 'value',
  var: 'variance',
  veh: 'vehicle',
  ver: 'version',
  vol: 'volume',
  wk: 'week',
  wt: 'weight',
  yr: 'year',
};

const ACRONYMS = new Set([
  'id',
  'ip',
  'rls',
  'sql',
  'url',
  'uuid',
  'utc',
  'gstin',
  'pan',
  'ifsc',
  'iban',
  'ssn',
  'otp',
]);

function titleWord(w: string): string {
  if (!w) return '';
  if (ACRONYMS.has(w.toLowerCase())) return w.toUpperCase();
  return w[0]!.toUpperCase() + w.slice(1).toLowerCase();
}

/** 12 §2.6: split on `_` and camelCase, expand abbreviations, Title Case. */
export function humanizeIdentifier(name: string): string {
  const parts = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .split(/[_\s-]+/)
    .filter(Boolean);
  if (parts.length === 0) return name;
  const words = parts.map((p, idx) => {
    const low = p.toLowerCase();
    // Preserve short `min` as "minimum" only when at start or standalone, and "minute" when suffix like duration_min
    const expanded =
      low === 'min' && idx === parts.length - 1 && parts.length > 1 ? 'minutes' : (ABBREVIATIONS[low] ?? low);
    return titleWord(expanded);
  });
  // Sentence/Title-style entity/column label matching Title Case expectations
  return words.join(' ');
}

/** 12 §2.6: metric label rule. */
export function metricLabel(
  agg: 'count' | 'sum' | 'avg' | 'min' | 'max' | 'count_distinct',
  entityLabel: string,
  colName?: string,
): string {
  if (agg === 'count') return `${entityLabel} count`;
  const colLabel = colName ? humanizeIdentifier(colName) : entityLabel;
  if (agg === 'sum') return colLabel;
  if (agg === 'avg') return `Average ${colLabel}`;
  if (agg === 'min') return `Minimum ${colLabel}`;
  if (agg === 'max') return `Maximum ${colLabel}`;
  return `Unique ${entityLabel}`;
}

/** 12 §2.4 rule 3: alias from the initials of the entity name, made unique. */
export function uniqueAlias(name: string, used: Set<string>): string {
  const parts = name.toLowerCase().split('_').filter(Boolean);
  const base = (parts.map((p) => p[0]).join('') || 'e').replace(/[^a-z0-9_]/g, '');
  const sanitized = /^[a-z]/.test(base) ? base.slice(0, 14) : `e${base.slice(0, 13)}`;
  if (!used.has(sanitized)) {
    used.add(sanitized);
    return sanitized;
  }
  for (let n = 2; ; n++) {
    const cand = `${sanitized.slice(0, 14)}${n}`;
    if (!used.has(cand)) {
      used.add(cand);
      return cand;
    }
  }
}

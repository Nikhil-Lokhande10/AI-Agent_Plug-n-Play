import { metricEntity, timeColumn } from '../load.js';
import type { LoadedLayer, PlannerQuery } from '../types.js';
import { damerauLevenshtein } from '../values.js';

export interface RetrievalConfig {
  maxMetrics: number;
  maxDimensions: number;
  fullCatalogBelow: number;
}

export interface RetrievalResult {
  metrics: string[];
  dimensions: string[];
  truncated: boolean;
}

const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'of',
  'in',
  'on',
  'at',
  'to',
  'for',
  'by',
  'with',
  'from',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'have',
  'has',
  'had',
  'do',
  'does',
  'did',
  'will',
  'would',
  'could',
  'should',
  'may',
  'might',
  'can',
  'what',
  'which',
  'who',
  'whom',
  'whose',
  'when',
  'where',
  'why',
  'how',
  'this',
  'that',
  'these',
  'those',
  'we',
  'our',
  'us',
  'my',
  'your',
  'their',
  'it',
  'its',
  'per',
  'all',
  'each',
]);

function stem(token: string): string {
  if (token.endsWith('ies') && token.length - 3 >= 3) return `${token.slice(0, -3)}y`;
  if (token.endsWith('es') && token.length - 2 >= 3) return token.slice(0, -2);
  if (token.endsWith('s') && token.length - 1 >= 3) return token.slice(0, -1);
  if (token.endsWith('ing') && token.length - 3 >= 3) return token.slice(0, -3);
  if (token.endsWith('ed') && token.length - 2 >= 3) return token.slice(0, -2);
  return token;
}

/** 11 §8.2: lower-case, split on non-alphanumerics, drop stop-words, light suffix stemming. */
export function normaliseTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0 && !STOP_WORDS.has(t))
    .map(stem);
}

const normPhrase = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function trigrams(token: string): Set<string> {
  const out = new Set<string>();
  if (token.length < 3) {
    if (token.length > 0) out.add(token);
    return out;
  }
  for (let i = 0; i <= token.length - 3; i++) out.add(token.slice(i, i + 3));
  return out;
}

function trigramJaccard(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const g of ta) if (tb.has(g)) inter++;
  return inter / (ta.size + tb.size - inter);
}

interface Doc {
  name: string;
  order: number;
  tf: Map<string, number>;
  dl: number;
  phrases: string[];
}

function addTokens(tf: Map<string, number>, text: string, weight: number): number {
  let added = 0;
  for (const t of normaliseTokens(text)) {
    tf.set(t, (tf.get(t) ?? 0) + weight);
    added += weight;
  }
  return added;
}

function scoreBm25(docs: Doc[], qTokens: string[], qPhrase: string): Map<string, number> {
  const N = docs.length;
  const scores = new Map<string, number>();
  if (N === 0) return scores;
  const avgdl = docs.reduce((s, d) => s + d.dl, 0) / N || 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const k1 = 1.2;
  const b = 0.75;
  const idf = (t: string) => Math.log(1 + (N - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
  const weight = (tf: number, dl: number, term: string) =>
    idf(term) * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgdl))));

  const paddedQ = ` ${qPhrase} `;
  for (const d of docs) {
    let score = 0;
    for (const qt of qTokens) {
      const exact = d.tf.get(qt);
      if (exact !== undefined) {
        score += weight(exact, d.dl, qt);
      } else {
        let best = 0;
        for (const [it, itf] of d.tf) {
          if (trigramJaccard(qt, it) >= 0.5) {
            const w = 0.5 * weight(itf, d.dl, it);
            if (w > best) best = w;
          }
        }
        score += best;
      }
    }
    if (qPhrase.length > 0 && d.phrases.some((p) => p.length > 0 && paddedQ.includes(` ${p} `))) score += 3.0;
    scores.set(d.name, score);
  }
  return scores;
}

function matchesValue(qPhrase: string, rawQWords: string[], values: string[]): boolean {
  const paddedQ = ` ${qPhrase} `;
  for (const v of values) {
    const vp = normPhrase(v);
    if (!vp) continue;
    if (paddedQ.includes(` ${vp} `)) return true;
    const vWords = vp.split(' ').filter((w) => w.length >= 5);
    for (const vw of vWords) {
      for (const qw of rawQWords) {
        if (qw.length >= 5 && damerauLevenshtein(qw, vw) <= 1) return true;
      }
    }
  }
  return false;
}

/**
 * 11 §8: deterministic lexical retrieval over approved metrics and dimensions.
 * Selects a compact subset when the catalog exceeds `fullCatalogBelow`.
 */
export function retrieveCatalog(opts: {
  loaded: LoadedLayer;
  question: string;
  previous: PlannerQuery | null;
  config: RetrievalConfig;
  allowedValues: Record<string, string[]>;
}): RetrievalResult {
  const { loaded, question, previous, config, allowedValues } = opts;
  const { layer } = loaded;
  const metricNames = Object.keys(layer.metrics);
  const dimNames = Object.keys(layer.dimensions);

  if (metricNames.length + dimNames.length <= config.fullCatalogBelow) {
    return { metrics: metricNames, dimensions: dimNames, truncated: false };
  }

  const qTokens = normaliseTokens(question);
  const qPhrase = normPhrase(question);
  const rawQWords = qPhrase.split(' ').filter(Boolean);

  const metricDocs: Doc[] = metricNames.map((name, order) => {
    const m = layer.metrics[name]!;
    const entName = metricEntity(layer, m);
    const entLabel = entName ? (layer.entities[entName]?.label ?? '') : '';
    const tf = new Map<string, number>();
    let dl = 0;
    dl += addTokens(tf, name.replace(/_/g, ' '), 1);
    dl += addTokens(tf, m.label, 1);
    for (const s of m.synonyms) dl += addTokens(tf, s, 1);
    dl += addTokens(tf, m.description, 1);
    dl += addTokens(tf, entLabel, 1);
    if (entName) {
      for (const dName of loaded.reachable.get(entName) ?? []) {
        const d = layer.dimensions[dName];
        if (d) dl += addTokens(tf, d.label, 0.3);
      }
    }
    return { name, order, tf, dl, phrases: [normPhrase(m.label), ...m.synonyms.map(normPhrase)] };
  });

  const dimDocs: Doc[] = dimNames.map((name, order) => {
    const d = layer.dimensions[name]!;
    const entLabel = layer.entities[d.entity]?.label ?? '';
    const tf = new Map<string, number>();
    let dl = 0;
    dl += addTokens(tf, name.replace(/_/g, ' '), 1);
    dl += addTokens(tf, d.label, 1);
    for (const s of d.synonyms) dl += addTokens(tf, s, 1);
    dl += addTokens(tf, d.description, 1);
    dl += addTokens(tf, entLabel, 1);
    return { name, order, tf, dl, phrases: [normPhrase(d.label), ...d.synonyms.map(normPhrase)] };
  });

  const metricScores = scoreBm25(metricDocs, qTokens, qPhrase);
  const dimScores = scoreBm25(dimDocs, qTokens, qPhrase);
  for (const name of dimNames) {
    const d = layer.dimensions[name]!;
    const vals = d.valueLabels ? Object.values(d.valueLabels) : (allowedValues[name] ?? []);
    if (vals.length > 0 && matchesValue(qPhrase, rawQWords, vals)) {
      dimScores.set(name, (dimScores.get(name) ?? 0) + 4.0);
    }
  }

  const rankedMetrics = [...metricNames].sort(
    (a, b) =>
      (metricScores.get(b) ?? 0) - (metricScores.get(a) ?? 0) || metricNames.indexOf(a) - metricNames.indexOf(b),
  );
  const rankedDims = [...dimNames].sort(
    (a, b) => (dimScores.get(b) ?? 0) - (dimScores.get(a) ?? 0) || dimNames.indexOf(a) - dimNames.indexOf(b),
  );

  const selectedMetrics = new Set(rankedMetrics.slice(0, config.maxMetrics));
  const selectedDims = new Set(rankedDims.slice(0, config.maxDimensions));

  // Always included: previous request items
  if (previous) {
    for (const m of previous.metrics) if (Object.hasOwn(layer.metrics, m)) selectedMetrics.add(m);
    for (const d of previous.dimensions) if (Object.hasOwn(layer.dimensions, d)) selectedDims.add(d);
    for (const f of previous.filters) if (Object.hasOwn(layer.dimensions, f.dimension)) selectedDims.add(f.dimension);
  }
  // Always included: ratio metric numerators/denominators
  for (const m of [...selectedMetrics]) {
    const metric = layer.metrics[m];
    if (metric?.type === 'ratio') {
      selectedMetrics.add(metric.numerator);
      selectedMetrics.add(metric.denominator);
    }
  }
  // Always included: for each selected metric, its entity's first time dimension if any
  for (const m of [...selectedMetrics]) {
    const metric = layer.metrics[m];
    if (!metric) continue;
    const ent = metricEntity(layer, metric);
    if (!ent) continue;
    const tc = timeColumn(loaded, ent);
    const firstTimeDim = dimNames.find((dn) => {
      const d = layer.dimensions[dn]!;
      return d.entity === ent && (d.dataType === 'date' || (tc && tc.entity === ent && d.column === tc.column));
    });
    if (firstTimeDim) selectedDims.add(firstTimeDim);
  }

  const metrics = metricNames.filter((m) => selectedMetrics.has(m));
  const dimensions = dimNames.filter((d) => selectedDims.has(d));
  return {
    metrics,
    dimensions,
    truncated: metrics.length < metricNames.length || dimensions.length < dimNames.length,
  };
}

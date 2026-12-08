import { randomBytes } from 'node:crypto';

export type AttributeValue = string | number | boolean;
export type SpanAttributes = Record<string, AttributeValue>;

const SENSITIVE_KEY_RE =
  /(secret|token|password|passwd|authorization|cookie|connection[_-]?string|api[_-]?key|private[_-]?key|client[_-]?secret|db[_-]?url|dsn|credential)/i;

const SENSITIVE_VAL_RE =
  /(Bearer\s+[A-Za-z0-9._~+/-]+=*|postgres(?:ql)?:\/\/[^/\s:@]+:[^/\s@]+@|sk-[A-Za-z0-9]{12,}|wms_[A-Za-z0-9_-]{8,})/gi;

export const REDACTED_VALUE = '[REDACTED]';

/** Redact sensitive attribute keys and secret-like string values from telemetry attributes. */
export function redactAttributes(attrs: SpanAttributes): SpanAttributes {
  const clean: SpanAttributes = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      clean[key] = REDACTED_VALUE;
      continue;
    }
    if (typeof value === 'string') {
      clean[key] = value.replace(SENSITIVE_VAL_RE, REDACTED_VALUE);
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

export interface RecordedSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  status: 'ok' | 'error';
  errorMessage?: string;
  attributes: SpanAttributes;
}

export interface SpanExporter {
  export(spans: RecordedSpan[]): void;
}

/** In-memory span exporter with automatic redaction (safe for tests and diagnostics). */
export class RedactingMemoryExporter implements SpanExporter {
  readonly spans: RecordedSpan[] = [];

  export(spans: RecordedSpan[]): void {
    for (const span of spans) {
      this.spans.push({
        ...span,
        attributes: redactAttributes(span.attributes),
        ...(span.errorMessage !== undefined
          ? { errorMessage: span.errorMessage.replace(SENSITIVE_VAL_RE, REDACTED_VALUE) }
          : {}),
      });
    }
  }
}

export class ActiveSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly startMs: number;
  private attributes: SpanAttributes;
  private status: 'ok' | 'error' = 'ok';
  private errorMessage?: string;
  private ended = false;
  private readonly onFinish: (span: RecordedSpan) => void;

  constructor(
    name: string,
    opts: { traceId?: string; parentSpanId?: string; attributes?: SpanAttributes },
    onFinish: (span: RecordedSpan) => void,
  ) {
    this.traceId = opts.traceId ?? randomBytes(16).toString('hex');
    this.spanId = randomBytes(8).toString('hex');
    if (opts.parentSpanId !== undefined) this.parentSpanId = opts.parentSpanId;
    this.name = name;
    this.startMs = performance.now();
    this.attributes = redactAttributes(opts.attributes ?? {});
    this.onFinish = onFinish;
  }

  /** Format W3C `traceparent` header for cross-service propagation. */
  traceparent(): string {
    return `00-${this.traceId}-${this.spanId}-01`;
  }

  setAttribute(key: string, value: AttributeValue): void {
    this.attributes = { ...this.attributes, ...redactAttributes({ [key]: value }) };
  }

  recordError(err: unknown): void {
    this.status = 'error';
    const raw = err instanceof Error ? err.message : String(err);
    this.errorMessage = raw.replace(SENSITIVE_VAL_RE, REDACTED_VALUE);
  }

  end(): RecordedSpan {
    if (this.ended) {
      return {
        traceId: this.traceId,
        spanId: this.spanId,
        ...(this.parentSpanId !== undefined ? { parentSpanId: this.parentSpanId } : {}),
        name: this.name,
        startMs: this.startMs,
        endMs: this.startMs,
        durationMs: 0,
        status: this.status,
        ...(this.errorMessage !== undefined ? { errorMessage: this.errorMessage } : {}),
        attributes: this.attributes,
      };
    }
    this.ended = true;
    const endMs = performance.now();
    const record: RecordedSpan = {
      traceId: this.traceId,
      spanId: this.spanId,
      ...(this.parentSpanId !== undefined ? { parentSpanId: this.parentSpanId } : {}),
      name: this.name,
      startMs: this.startMs,
      endMs,
      durationMs: Math.max(0, Math.round((endMs - this.startMs) * 1000) / 1000),
      status: this.status,
      ...(this.errorMessage !== undefined ? { errorMessage: this.errorMessage } : {}),
      attributes: this.attributes,
    };
    this.onFinish(record);
    return record;
  }
}

/** Lightweight W3C TraceContext tracer exporting redacted OpenTelemetry-style spans. */
export class RedactingTracer {
  constructor(private readonly exporter: SpanExporter) {}

  startSpan(
    name: string,
    opts: { traceId?: string; parentSpanId?: string; attributes?: SpanAttributes } = {},
  ): ActiveSpan {
    return new ActiveSpan(name, opts, (span) => {
      this.exporter.export([span]);
    });
  }

  async withSpan<T>(
    name: string,
    fn: (span: ActiveSpan) => Promise<T> | T,
    opts: { traceId?: string; parentSpanId?: string; attributes?: SpanAttributes } = {},
  ): Promise<T> {
    const span = this.startSpan(name, opts);
    try {
      return await fn(span);
    } catch (err) {
      span.recordError(err);
      throw err;
    } finally {
      span.end();
    }
  }
}

function formatLabels(labels?: Record<string, string>): string {
  if (!labels) return '';
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return '';
  return `{${entries.map(([k, v]) => `${k}="${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;
}

/** Prometheus text-exposition metrics registry (`# HELP`, `# TYPE`, counters, gauges, histograms). */
export class MetricsRegistry {
  private readonly help = new Map<string, string>();
  private readonly kinds = new Map<string, 'counter' | 'gauge' | 'histogram'>();
  private readonly counters = new Map<string, number>();
  private readonly gauges = new Map<string, number>();
  private readonly histograms = new Map<
    string,
    { buckets: number[]; counts: number[]; sum: number; total: number }
  >();

  register(name: string, kind: 'counter' | 'gauge' | 'histogram', description: string): void {
    this.kinds.set(name, kind);
    this.help.set(name, description);
  }

  inc(name: string, labels?: Record<string, string>, delta = 1): void {
    const key = `${name}${formatLabels(labels)}`;
    if (!this.kinds.has(name)) this.register(name, 'counter', name);
    this.counters.set(key, (this.counters.get(key) ?? 0) + delta);
  }

  set(name: string, value: number, labels?: Record<string, string>): void {
    const key = `${name}${formatLabels(labels)}`;
    if (!this.kinds.has(name)) this.register(name, 'gauge', name);
    this.gauges.set(key, value);
  }

  observe(
    name: string,
    value: number,
    labels?: Record<string, string>,
    buckets: number[] = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
  ): void {
    const key = `${name}${formatLabels(labels)}`;
    if (!this.kinds.has(name)) this.register(name, 'histogram', name);
    let h = this.histograms.get(key);
    if (!h) {
      h = { buckets, counts: buckets.map(() => 0), sum: 0, total: 0 };
      this.histograms.set(key, h);
    }
    for (let i = 0; i < h.buckets.length; i++) {
      if (value <= h.buckets[i]!) h.counts[i] = (h.counts[i] ?? 0) + 1;
    }
    h.sum += value;
    h.total += 1;
  }

  /** Capture current Node process RSS memory in bytes. */
  sampleProcessMemory(): number {
    const rss = process.memoryUsage().rss;
    this.set('wingman_process_resident_memory_bytes', rss);
    return rss;
  }

  renderPrometheus(): string {
    const lines: string[] = [];
    const emittedHeader = new Set<string>();

    const emitHeader = (name: string) => {
      if (emittedHeader.has(name)) return;
      emittedHeader.add(name);
      lines.push(`# HELP ${name} ${this.help.get(name) ?? name}`);
      lines.push(`# TYPE ${name} ${this.kinds.get(name) ?? 'counter'}`);
    };

    for (const [series, val] of [...this.counters.entries()].sort()) {
      const name = series.split('{')[0]!;
      emitHeader(name);
      lines.push(`${series} ${val}`);
    }
    for (const [series, val] of [...this.gauges.entries()].sort()) {
      const name = series.split('{')[0]!;
      emitHeader(name);
      lines.push(`${series} ${val}`);
    }
    for (const [series, h] of [...this.histograms.entries()].sort()) {
      const braceIdx = series.indexOf('{');
      const name = braceIdx >= 0 ? series.slice(0, braceIdx) : series;
      const baseLabels = braceIdx >= 0 ? series.slice(braceIdx + 1, -1) : '';
      emitHeader(name);
      for (let i = 0; i < h.buckets.length; i++) {
        const le = `le="${h.buckets[i]}"`;
        const lbl = baseLabels ? `{${baseLabels},${le}}` : `{${le}}`;
        lines.push(`${name}_bucket${lbl} ${h.counts[i]}`);
      }
      const infLbl = baseLabels ? `{${baseLabels},le="+Inf"}` : `{le="+Inf"}`;
      lines.push(`${name}_bucket${infLbl} ${h.total}`);
      lines.push(`${name}_sum${braceIdx >= 0 ? series.slice(braceIdx) : ''} ${h.sum}`);
      lines.push(`${name}_count${braceIdx >= 0 ? series.slice(braceIdx) : ''} ${h.total}`);
    }

    return `${lines.join('\n')}\n`;
  }
}

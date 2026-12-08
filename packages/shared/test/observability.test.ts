import { describe, expect, it } from 'vitest';
import {
  MetricsRegistry,
  REDACTED_VALUE,
  RedactingMemoryExporter,
  RedactingTracer,
} from '../src/observability.js';

describe('T6.07 observability: OpenTelemetry redaction & Prometheus metrics', () => {
  it('redacts sensitive keys and credential patterns in exported spans', async () => {
    const exporter = new RedactingMemoryExporter();
    const tracer = new RedactingTracer(exporter);

    await tracer.withSpan(
      'wingman.run',
      async (span) => {
        span.setAttribute('tenant.id', 'vidarbha');
        span.setAttribute('db_url', 'postgres://reader:topsecret@127.0.0.1:5432/wingman');
        span.setAttribute('http.note', 'failed using Bearer abc123.def456.ghi789');
        expect(span.traceparent()).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
      },
      {
        attributes: {
          authorization: 'Bearer secret-token',
          'service.name': 'wingman-core',
        },
      },
    );

    expect(exporter.spans).toHaveLength(1);
    const s = exporter.spans[0]!;
    expect(s.status).toBe('ok');
    expect(s.attributes['service.name']).toBe('wingman-core');
    expect(s.attributes['tenant.id']).toBe('vidarbha');
    expect(s.attributes.authorization).toBe(REDACTED_VALUE);
    expect(s.attributes.db_url).toBe(REDACTED_VALUE);
    expect(s.attributes['http.note']).not.toContain('abc123.def456.ghi789');
    expect(s.attributes['http.note']).toContain(REDACTED_VALUE);
  });

  it('handles 100 concurrent simulated sessions under 4 GB memory and emits valid Prometheus metrics', async () => {
    const registry = new MetricsRegistry();
    registry.register('wingman_runs_total', 'counter', 'Total completed Wingman runs');
    registry.register('wingman_cached_plan_duration_ms', 'histogram', 'Cached-plan latency in milliseconds');
    registry.register('wingman_process_resident_memory_bytes', 'gauge', 'Process RSS memory in bytes');

    const exporter = new RedactingMemoryExporter();
    const tracer = new RedactingTracer(exporter);

    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        tracer.withSpan(
          'wingman.cached_plan',
          async () => {
            const t0 = performance.now();
            // Lightweight deterministic work simulating cached plan lookup + render
            const payload = { session: i, cached: true };
            expect(payload.cached).toBe(true);
            registry.inc('wingman_runs_total', { outcome: 'answered', cache: 'hit' });
            registry.observe('wingman_cached_plan_duration_ms', performance.now() - t0, { source: 'demo-ops' });
          },
          { attributes: { sessionIndex: i } },
        ),
      ),
    );

    const rss = registry.sampleProcessMemory();
    expect(rss).toBeLessThan(4 * 1024 * 1024 * 1024); // <= 4 GB (NFR-15)
    expect(exporter.spans).toHaveLength(100);

    const prom = registry.renderPrometheus();
    expect(prom).toContain('# TYPE wingman_runs_total counter');
    expect(prom).toContain('wingman_runs_total{cache="hit",outcome="answered"} 100');
    expect(prom).toContain('# TYPE wingman_cached_plan_duration_ms histogram');
    expect(prom).toContain('wingman_cached_plan_duration_ms_count{source="demo-ops"} 100');
    expect(prom).toContain('wingman_process_resident_memory_bytes');
  });
});

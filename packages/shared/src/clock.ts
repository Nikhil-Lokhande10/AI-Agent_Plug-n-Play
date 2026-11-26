import { Temporal } from '@js-temporal/polyfill';

export { Temporal };

export interface Clock {
  now(): Temporal.Instant;
}

// The only place in the repo allowed to read the wall clock (CLAUDE.md rule 10).
export const systemClock: Clock = { now: () => Temporal.Now.instant() };

export function fixedClock(iso: string): Clock {
  const instant = Temporal.Instant.from(iso);
  return { now: () => instant };
}

/** Milliseconds since the epoch, for timings. */
export function monotonicMs(): number {
  return performance.now();
}

import { createHash } from 'node:crypto';
import { type DestinationStream, type Logger, pino } from 'pino';

export type { DestinationStream, Logger };

export const REDACT_PATHS = [
  'params',
  'rows',
  'values',
  'question',
  'password',
  '*.params',
  '*.rows',
  '*.values',
  '*.question',
  '*.password',
  'req.headers.authorization',
  'req.headers.cookie',
];

export function createLogger(opts: { level?: string; destination?: DestinationStream } = {}): Logger {
  return pino(
    { level: opts.level ?? 'info', redact: { paths: REDACT_PATHS, censor: '[redacted]' }, base: { svc: 'wingman' } },
    opts.destination,
  );
}

export const childLogger = (logger: Logger, bindings: Record<string, unknown>): Logger => logger.child(bindings);

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

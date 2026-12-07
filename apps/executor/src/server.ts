import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { ajvMessages, createAjv, type Logger, problem, toProblem, WingmanError } from '@wingman/shared';
import { DEFAULT_LIMITS, type EngineLimits, runQuery } from './engine.js';
import { encodeFrame, FrameReader, FrameTooLarge, MAX_FRAME_BYTES, QueryRequestSchema } from './protocol.js';

export interface ExecutorOptions {
  /** A Unix socket path (Linux, the container) or a named pipe (\\.\pipe\…, Windows dev). */
  socketPath: string;
  limits?: Partial<EngineLimits>;
  maxConcurrent?: number;
  logger?: Logger;
}

const checkRequest = createAjv().compile(QueryRequestSchema);

/** Start the executor service: one request per connection, at most `maxConcurrent` at a time. */
export async function startExecutor(opts: ExecutorOptions): Promise<Server> {
  const limits = { ...DEFAULT_LIMITS, ...opts.limits };
  const maxConcurrent = opts.maxConcurrent ?? 4;
  const log = opts.logger;
  let running = 0;

  const reply = (socket: Socket, body: unknown) => socket.end(encodeFrame(body));
  const fail = (socket: Socket, e: unknown) => reply(socket, { ok: false, problem: toProblem(e) });

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const reader = new FrameReader(MAX_FRAME_BYTES);
    let done = false;
    socket.setTimeout(limits.timeoutMs + 5_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('data', async (chunk) => {
      if (done) return;
      let req: unknown;
      try {
        req = reader.push(chunk);
        if (req === null) return;
      } catch (e) {
        done = true;
        const tooLarge = e instanceof FrameTooLarge;
        log?.warn({ tooLarge }, 'executor.bad_frame');
        return fail(
          socket,
          tooLarge
            ? new WingmanError('LIMIT_EXCEEDED', 'the request is larger than 16 MiB')
            : new WingmanError('INPUT_INVALID', 'the request is not a valid frame'),
        );
      }
      done = true;
      if (!checkRequest(req))
        return fail(socket, new WingmanError('INPUT_INVALID', ajvMessages(checkRequest.errors).slice(0, 5).join('; ')));
      if (running >= maxConcurrent) return fail(socket, new WingmanError('LIMIT_EXCEEDED', 'the executor is busy'));
      running++;
      try {
        const result = await runQuery(req, limits, log);
        const frame = encodeFrame(result);
        if (frame.length - 4 > MAX_FRAME_BYTES) throw new WingmanError('LIMIT_EXCEEDED', 'the result is too large');
        log?.info({ rows: result.rows.length, truncated: result.truncated, ms: result.ms }, 'executor.query');
        socket.end(frame);
      } catch (e) {
        log?.info({ code: toProblem(e).code }, 'executor.query');
        fail(socket, e);
      } finally {
        running--;
      }
    });
    socket.on('end', () => {
      if (!done) {
        done = true;
        reply(socket, { ok: false, problem: problem('INPUT_INVALID', 'the request ended early') });
      }
    });
  });

  const isPipe = opts.socketPath.startsWith('\\\\');
  if (!isPipe && existsSync(opts.socketPath)) unlinkSync(opts.socketPath); // a stale socket from a crash
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.socketPath, () => resolve());
  });
  if (!isPipe) chmodSync(opts.socketPath, 0o660); // the core's group only
  return server;
}

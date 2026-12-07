import { connect } from 'node:net';
import { WingmanError } from '@wingman/shared';
import { encodeFrame, FrameReader, MAX_FRAME_BYTES, type QueryRequest, type QueryResult } from './protocol.js';

/** Send one query to the executor and wait for its answer; a problem from the executor is thrown. */
export function executorQuery(socketPath: string, req: QueryRequest, timeoutMs = 15_000): Promise<QueryResult> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    const reader = new FrameReader(MAX_FRAME_BYTES);
    const unavailable = () => new WingmanError('INTERNAL', 'the executor is unavailable');
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new WingmanError('QUERY_TIMEOUT', 'the executor did not answer in time'));
    });
    socket.on('error', () => reject(unavailable()));
    // write, not end: Windows named pipes (dev) have no half-close; the server reads by length and closes.
    socket.on('connect', () => socket.write(encodeFrame(req)));
    socket.on('data', (chunk) => {
      try {
        const res = reader.push(chunk) as
          | (QueryResult & { ok: true })
          | { ok: false; problem: { code: WingmanError['code']; detail?: string; status: number } }
          | null;
        if (res === null) return;
        socket.destroy();
        if (res.ok) resolve(res);
        else reject(new WingmanError(res.problem.code, res.problem.detail, { status: res.problem.status }));
      } catch {
        socket.destroy();
        reject(unavailable());
      }
    });
  });
}

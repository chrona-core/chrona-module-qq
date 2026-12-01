import { createHash, randomUUID } from 'node:crypto';
import declarations from './observation-declarations.json';

const point = declarations.points[0]!;
type Report = { pointId: string; eventId: string; count: number; firstAt: string; lastAt: string };
type Send = (report: Report) => Promise<unknown>;

export const executionObservationId = (runId: string) => `f${createHash('sha256').update(runId).digest('hex')}`;

export function createExecutionObservations(send: Send, now = Date.now) {
  let nextWindow = 0;
  let retryAt = 0;
  let pending: Report | undefined;
  let inFlight: Report | undefined;
  let sending = false;

  function flush() {
    if (sending || now() < retryAt) return;
    if (!inFlight && pending && now() >= nextWindow) {
      inFlight = pending;
      pending = undefined;
    }
    if (!inFlight) return;
    const report = inFlight;
    sending = true;
    void Promise.resolve().then(() => send(report)).then(() => {
      inFlight = undefined;
    }, error => {
      const code = (error as { code?: string } | null)?.code;
      console.error(JSON.stringify({ component: 'qq', event: 'observation_send_failed', reason: code === 'invalid' || code === 'forbidden' ? 'rejected' : 'unavailable' }));
      if (code === 'invalid' || code === 'forbidden') inFlight = undefined;
      retryAt = now() + point.windowMs;
    }).finally(() => { sending = false; });
  }

  return {
    failed(runId: string) {
      const time = now(), at = new Date(time).toISOString();
      if (!inFlight && !pending && time >= nextWindow) {
        nextWindow = time + point.windowMs;
        inFlight = { pointId: point.id, eventId: executionObservationId(runId), count: 1, firstAt: at, lastAt: at };
        return;
      }
      if (!pending) pending = { pointId: point.id, eventId: `s${createHash('sha256').update(randomUUID()).digest('hex')}`, count: 1, firstAt: at, lastAt: at };
      else {
        pending.count = Math.min(point.maxCount, pending.count + 1);
        if (at < pending.firstAt) pending.firstAt = at;
        if (at > pending.lastAt) pending.lastAt = at;
      }
    },
    flush,
  };
}

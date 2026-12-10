import { dispatchInBackground } from '../alerts';
import { runProbe } from '../probes';
import { acquireLock, keys, releaseLock } from '../redis/client';
import { evaluate } from '../services/evaluator';
import { saveResult } from '../services/history';
import { Monitor } from '../services/monitors';

/** Run one check end-to-end: probe -> store -> evaluate -> alert. */
export async function runCheck(m: Monitor) {
  const lockKey = keys.lock(m.id);
  // Lock so the same monitor is never checked twice at once (e.g. "check now" during a scheduled run).
  if (!(await acquireLock(lockKey, m.timeout_ms * 6 + 5000))) return null;
  try {
    const result = await runProbe(m);
    const row = await saveResult(m.id, result);
    const events = await evaluate(m, result);
    dispatchInBackground(events);
    return { result: row, events: events.map((e) => e.type) };
  } finally {
    await releaseLock(lockKey);
  }
}

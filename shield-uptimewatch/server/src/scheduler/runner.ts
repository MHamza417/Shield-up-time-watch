import { dispatchInBackground } from '../alerts';
import { runProbe } from '../probes';
import { evaluate } from '../services/evaluator';
import { saveResult } from '../services/history';
import { Monitor } from '../services/monitors';

/** Run one check end-to-end: probe -> store -> evaluate -> alert. */
export async function runCheck(m: Monitor) {
  const result = await runProbe(m);
  const row = await saveResult(m.id, result);
  const events = await evaluate(m, result);
  dispatchInBackground(events);
  return { result: row, events: events.map((e) => e.type) };
}

import cron, { ScheduledTask } from 'node-cron';
import { env } from '../config/env';
import { acquireLock, keys } from '../redis/client';
import { purgeOldResults } from '../services/history';
import { claimDueMonitors } from '../services/monitors';
import { createLimiter } from './limiter';
import { runCheck } from './runner';

const limit = createLimiter(env.CHECK_CONCURRENCY);
const tasks: ScheduledTask[] = [];
let ticking = false;

/**
 * One node-cron "tick" (default every 15s) claims the monitors that are due and runs their checks
 * with a concurrency limit. Each monitor's own interval is stored in the DB (next_check_at).
 */
export async function tick(): Promise<number> {
  if (ticking) return 0; // previous tick still claiming
  ticking = true;
  try {
    if (!(await acquireLock(keys.schedulerLock, 10_000))) return 0;
    const due = await claimDueMonitors();
    for (const m of due) {
      limit(() => runCheck(m)).catch((err) => console.error(`[scheduler] check #${m.id} failed`, err));
    }
    return due.length;
  } catch (err) {
    console.error('[scheduler] tick error', (err as Error).message);
    return 0;
  } finally {
    ticking = false;
  }
}

export function startScheduler(): void {
  if (!cron.validate(env.SCHEDULER_TICK_CRON)) throw new Error(`Invalid SCHEDULER_TICK_CRON: ${env.SCHEDULER_TICK_CRON}`);
  tasks.push(cron.schedule(env.SCHEDULER_TICK_CRON, () => { void tick(); }));
  // Daily housekeeping at 03:17: keep 30 days of raw check history.
  tasks.push(cron.schedule('17 3 * * *', async () => {
    const n = await purgeOldResults(30).catch(() => 0);
    console.log(`[scheduler] purged ${n} old check results`);
  }));
  console.log(`[scheduler] started (tick "${env.SCHEDULER_TICK_CRON}", concurrency ${env.CHECK_CONCURRENCY})`);
}

export function stopScheduler(): void {
  tasks.splice(0).forEach((t) => t.stop());
}

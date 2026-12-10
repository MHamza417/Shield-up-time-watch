import { query } from '../db/pool';
import { ProbeResult } from '../probes';
import { keys, redis } from '../redis/client';
import { AlertEvent } from '../alerts/types';
import { formatDuration, openIncident, resolveIncident } from './incidents';
import { Monitor, scheduleSoon } from './monitors';

const SSL_THRESHOLDS = [30, 14, 7, 3, 1];
const RETRY_SECONDS = 15;

/**
 * Turns a raw probe result into a confirmed status change.
 * - A monitor only goes DOWN after `failure_threshold` consecutive failures (anti-flapping),
 *   with a quick re-check in between.
 * - Incidents open on UP->DOWN and close on DOWN->UP.
 * - Returns the alert events to send (state changes + SSL expiry thresholds).
 */
export async function evaluate(m: Monitor, r: ProbeResult): Promise<AlertEvent[]> {
  const events: AlertEvent[] = [];
  const stateKey = keys.state(m.id);
  const prev = (m.status === 'pending' || m.status === 'paused') ? null : m.status;
  let confirmed: Monitor['status'] = m.status;

  if (r.status === 'down') {
    const failures = await redis.hincrby(stateKey, 'failures', 1);
    if (failures >= m.failure_threshold) {
      confirmed = 'down';
      if (prev !== 'down') {
        const cause = r.error ?? 'Check failed';
        await openIncident(m.id, cause);
        events.push({ type: 'down', monitor: m, message: cause });
      }
    } else {
      await scheduleSoon(m.id, Math.min(RETRY_SECONDS, m.interval_sec)); // confirm quickly
      if (m.status === 'pending') confirmed = 'pending';
    }
  } else {
    await redis.hset(stateKey, 'failures', 0);
    confirmed = r.status;
    if (prev === 'down') {
      const inc = await resolveIncident(m.id);
      const dur = inc ? Math.round((new Date(inc.resolved_at!).getTime() - new Date(inc.started_at).getTime()) / 1000) : 0;
      events.push({ type: 'recovery', monitor: m, message: `Back up after ${formatDuration(dur)} of downtime` });
    }
  }

  // SSL expiry warnings: alert once per threshold crossed (30/14/7/3/1 days), plus once when expired.
  if (r.ssl) {
    const days = r.ssl.daysLeft;
    if (days < 0) {
      if (await firstTime(m.id, 'ssl:expired', 60 * 86400)) {
        events.push({ type: 'ssl_expired', monitor: m, message: `SSL certificate EXPIRED on ${r.ssl.validTo.slice(0, 10)}` });
      }
    } else {
      const crossed = SSL_THRESHOLDS.filter((t) => t <= m.ssl_warn_days && days <= t).pop();
      if (crossed !== undefined && (await firstTime(m.id, `ssl:${crossed}:${r.ssl.validTo}`, 60 * 86400))) {
        events.push({ type: 'ssl_expiring', monitor: m, message: `SSL certificate expires in ${days} day(s) (${r.ssl.validTo.slice(0, 10)})` });
      }
    }
  }

  await query('UPDATE monitors SET status = $2, last_checked_at = now() WHERE id = $1', [m.id, confirmed]);
  await redis.hset(stateKey, {
    status: confirmed,
    lastStatus: r.status,
    lastResponseMs: r.responseMs ?? '',
    lastError: r.error ?? '',
    lastCheckedAt: new Date().toISOString(),
  });
  return events;
}

/** Redis SET NX as a "send only once" guard. */
async function firstTime(monitorId: number, tag: string, ttlSec: number): Promise<boolean> {
  return (await redis.set(keys.alertSent(monitorId, tag), '1', 'EX', ttlSec, 'NX')) === 'OK';
}

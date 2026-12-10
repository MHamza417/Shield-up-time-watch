import { query, queryOne } from '../db/pool';
import { ProbeResult } from '../probes';
import { keys, RECENT_LIMIT, redis } from '../redis/client';

export interface CheckResultRow {
  id: number;
  monitor_id: number;
  checked_at: string;
  status: 'up' | 'down' | 'degraded';
  response_ms: number | null;
  http_code: number | null;
  error_message: string | null;
  ssl_days_left: number | null;
  ssl_valid_to: string | null;
  ssl_issuer: string | null;
}

export async function saveResult(monitorId: number, r: ProbeResult): Promise<CheckResultRow> {
  const row = (await queryOne<CheckResultRow>(
    `INSERT INTO check_results (monitor_id, status, response_ms, http_code, error_message, ssl_days_left, ssl_valid_to, ssl_issuer)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [monitorId, r.status, r.responseMs, r.httpCode ?? null, r.error ?? null,
      r.ssl?.daysLeft ?? null, r.ssl?.validTo ?? null, r.ssl?.issuer ?? null],
  ))!;
  // Keep the latest results in Redis for fast dashboard sparklines.
  await redis
    .multi()
    .lpush(keys.recent(monitorId), JSON.stringify({ t: row.checked_at, s: row.status, ms: row.response_ms }))
    .ltrim(keys.recent(monitorId), 0, RECENT_LIMIT - 1)
    .exec();
  return row;
}

export async function recentFromCache(monitorId: number, n = 50) {
  const items = await redis.lrange(keys.recent(monitorId), 0, n - 1);
  return items.map((i) => JSON.parse(i) as { t: string; s: string; ms: number | null }).reverse();
}

const RANGES: Record<string, string> = { '1h': '1 hour', '24h': '24 hours', '7d': '7 days', '30d': '30 days', '90d': '90 days' };
export const rangeInterval = (r: string) => RANGES[r] ?? RANGES['24h'];

export async function getHistory(monitorId: number, range: string, limit = 500) {
  return query<CheckResultRow>(
    `SELECT * FROM (
       SELECT * FROM check_results WHERE monitor_id = $1 AND checked_at > now() - $2::interval
       ORDER BY checked_at DESC LIMIT $3) t ORDER BY checked_at ASC`,
    [monitorId, rangeInterval(range), limit],
  );
}

/** Uptime % (degraded counts as up) and average response time, per monitor. */
export async function uptimeStats(range: string, monitorId?: number) {
  return query<{ monitor_id: number; total: number; up: number; uptime: number | null; avg_ms: number | null }>(
    `SELECT monitor_id,
            count(*)::int AS total,
            count(*) FILTER (WHERE status <> 'down')::int AS up,
            round(100.0 * count(*) FILTER (WHERE status <> 'down') / NULLIF(count(*), 0), 2)::float AS uptime,
            round(avg(response_ms))::int AS avg_ms
     FROM check_results
     WHERE checked_at > now() - $1::interval ${monitorId ? 'AND monitor_id = $2' : ''}
     GROUP BY monitor_id`,
    monitorId ? [rangeInterval(range), monitorId] : [rangeInterval(range)],
  );
}

/** Daily uptime buckets for the status page bars (last N days). */
export async function dailyBuckets(monitorIds: number[], days = 90) {
  if (!monitorIds.length) return [];
  return query<{ monitor_id: number; day: string; total: number; down: number }>(
    `SELECT monitor_id, to_char(date_trunc('day', checked_at), 'YYYY-MM-DD') AS day,
            count(*)::int AS total, count(*) FILTER (WHERE status = 'down')::int AS down
     FROM check_results
     WHERE monitor_id = ANY($1) AND checked_at > now() - ($2 || ' days')::interval
     GROUP BY monitor_id, day ORDER BY day`,
    [monitorIds, days],
  );
}

export async function latestSsl(monitorId: number) {
  return queryOne<{ ssl_days_left: number; ssl_valid_to: string; ssl_issuer: string; checked_at: string }>(
    `SELECT ssl_days_left, ssl_valid_to, ssl_issuer, checked_at FROM check_results
     WHERE monitor_id = $1 AND ssl_valid_to IS NOT NULL ORDER BY checked_at DESC LIMIT 1`,
    [monitorId],
  );
}

export async function purgeOldResults(days: number): Promise<number> {
  const rows = await query(`DELETE FROM check_results WHERE checked_at < now() - ($1 || ' days')::interval RETURNING id`, [days]);
  return rows.length;
}

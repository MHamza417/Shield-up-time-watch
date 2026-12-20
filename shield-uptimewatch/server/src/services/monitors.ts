import { query, queryOne } from '../db/pool';

export type MonitorType = 'http' | 'tcp' | 'ssl';
export type MonitorStatus = 'pending' | 'up' | 'down' | 'degraded' | 'paused';

export interface Monitor {
  id: number;
  name: string;
  type: MonitorType;
  target: string;
  port: number | null;
  interval_sec: number;
  timeout_ms: number;
  expected_status: string;
  keyword: string | null;
  slow_threshold_ms: number;
  ssl_warn_days: number;
  failure_threshold: number;
  is_active: boolean;
  is_public: boolean;
  alert_email: string | null;
  status: MonitorStatus;
  last_checked_at: string | null;
  next_check_at: string;
  consecutive_failures: number;
  last_response_ms: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export const EDITABLE_FIELDS = [
  'name', 'type', 'target', 'port', 'interval_sec', 'timeout_ms', 'expected_status', 'keyword',
  'slow_threshold_ms', 'ssl_warn_days', 'failure_threshold', 'is_active', 'is_public', 'alert_email',
] as const;
export type MonitorInput = Partial<Pick<Monitor, (typeof EDITABLE_FIELDS)[number]>>;

export async function listMonitors(): Promise<Monitor[]> {
  return query<Monitor>('SELECT * FROM monitors ORDER BY id');
}

export async function getMonitor(id: number): Promise<Monitor | null> {
  return queryOne<Monitor>('SELECT * FROM monitors WHERE id = $1', [id]);
}

export async function countMonitors(): Promise<number> {
  const r = await queryOne<{ n: string }>('SELECT count(*) AS n FROM monitors');
  return Number(r?.n ?? 0);
}

export async function createMonitor(input: MonitorInput): Promise<Monitor> {
  const cols = EDITABLE_FIELDS.filter((f) => input[f] !== undefined);
  const vals = cols.map((c) => input[c]);
  const sql = `INSERT INTO monitors (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`;
  return (await queryOne<Monitor>(sql, vals))!;
}

export async function updateMonitor(id: number, input: MonitorInput): Promise<Monitor | null> {
  const cols = EDITABLE_FIELDS.filter((f) => input[f] !== undefined);
  if (!cols.length) return getMonitor(id);
  const sets = cols.map((c, i) => `${c} = $${i + 2}`);
  // Changing target/type resets status and checks it right away.
  const resetCheck = cols.some((c) => c === 'target' || c === 'type' || c === 'port' || c === 'is_active');
  const extra = resetCheck ? `, next_check_at = now(), status = CASE WHEN is_active THEN 'pending' ELSE status END` : '';
  const sql = `UPDATE monitors SET ${sets.join(', ')}, updated_at = now() ${extra} WHERE id = $1 RETURNING *`;
  const m = await queryOne<Monitor>(sql, [id, ...cols.map((c) => input[c])]);
  if (m && resetCheck) await query(`UPDATE monitors SET consecutive_failures = 0 WHERE id = $1`, [id]);
  if (m && !m.is_active) await query(`UPDATE monitors SET status = 'paused' WHERE id = $1`, [id]);
  return m ? getMonitor(id) : null;
}

export async function deleteMonitor(id: number): Promise<boolean> {
  const rows = await query('DELETE FROM monitors WHERE id = $1 RETURNING id', [id]);
  return rows.length > 0;
}

/**
 * Atomically claim monitors that are due and push their next_check_at forward.
 * FOR UPDATE SKIP LOCKED means two scheduler instances can never claim the same monitor.
 */
export async function claimDueMonitors(limit = 200): Promise<Monitor[]> {
  return query<Monitor>(
    `UPDATE monitors m SET next_check_at = now() + (m.interval_sec || ' seconds')::interval
     WHERE m.id IN (
       SELECT id FROM monitors WHERE is_active AND next_check_at <= now()
       ORDER BY next_check_at LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING m.*`,
    [limit],
  );
}

export async function scheduleSoon(id: number, seconds: number): Promise<void> {
  await query(`UPDATE monitors SET next_check_at = now() + ($2 || ' seconds')::interval WHERE id = $1`, [id, seconds]);
}

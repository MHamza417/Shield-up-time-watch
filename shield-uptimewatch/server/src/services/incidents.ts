import { query, queryOne } from '../db/pool';

export interface Incident {
  id: number;
  monitor_id: number;
  started_at: string;
  resolved_at: string | null;
  cause: string | null;
}

export async function openIncident(monitorId: number, cause: string): Promise<Incident> {
  // The partial unique index guarantees max one open incident per monitor.
  const existing = await getOpenIncident(monitorId);
  if (existing) return existing;
  return (await queryOne<Incident>(
    'INSERT INTO incidents (monitor_id, cause) VALUES ($1, $2) RETURNING *', [monitorId, cause],
  ))!;
}

export async function resolveIncident(monitorId: number): Promise<Incident | null> {
  return queryOne<Incident>(
    'UPDATE incidents SET resolved_at = now() WHERE monitor_id = $1 AND resolved_at IS NULL RETURNING *',
    [monitorId],
  );
}

export async function getOpenIncident(monitorId: number): Promise<Incident | null> {
  return queryOne<Incident>('SELECT * FROM incidents WHERE monitor_id = $1 AND resolved_at IS NULL', [monitorId]);
}

export async function listIncidents(opts: { monitorId?: number; limit?: number; publicOnly?: boolean } = {}) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.monitorId) { params.push(opts.monitorId); where.push(`i.monitor_id = $${params.length}`); }
  if (opts.publicOnly) where.push('m.is_public');
  params.push(opts.limit ?? 50);
  return query<Incident & { monitor_name: string; duration_sec: number }>(
    `SELECT i.*, m.name AS monitor_name,
            EXTRACT(EPOCH FROM (COALESCE(i.resolved_at, now()) - i.started_at))::int AS duration_sec
     FROM incidents i JOIN monitors m ON m.id = i.monitor_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY i.started_at DESC LIMIT $${params.length}`,
    params,
  );
}

export function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return [h && `${h}h`, m && `${m}m`, `${s}s`].filter(Boolean).join(' ');
}

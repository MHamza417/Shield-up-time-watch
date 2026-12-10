import { Router } from 'express';
import { env } from '../../config/env';
import { query } from '../../db/pool';
import { dailyBuckets, uptimeStats } from '../../services/history';
import { listIncidents } from '../../services/incidents';
import { ah } from '../middleware/errors';

export const publicRouter = Router();

/**
 * Public status page data. Deliberately minimal: no targets, URLs, IPs, ports or raw error
 * messages are exposed — only names, status and uptime.
 */
publicRouter.get('/status', ah(async (_req, res) => {
  const monitors = await query<{ id: number; name: string; type: string; status: string }>(
    `SELECT id, name, type, status FROM monitors WHERE is_public AND is_active ORDER BY name`);
  const ids = monitors.map((m) => m.id);
  const [s24, s90, buckets, incidents] = await Promise.all([
    uptimeStats('24h'), uptimeStats('90d'), dailyBuckets(ids, 90), listIncidents({ publicOnly: true, limit: 10 }),
  ]);
  const u24 = new Map(s24.map((r) => [r.monitor_id, r.uptime]));
  const u90 = new Map(s90.map((r) => [r.monitor_id, r.uptime]));

  const services = monitors.map((m) => ({
    id: m.id,
    name: m.name,
    status: m.status === 'pending' ? 'unknown' : m.status,
    uptime_24h: u24.get(m.id) ?? null,
    uptime_90d: u90.get(m.id) ?? null,
    days: buckets.filter((b) => b.monitor_id === m.id).map((b) => ({ day: b.day, total: b.total, down: b.down })),
  }));
  const anyDown = services.some((s) => s.status === 'down');
  const anyDegraded = services.some((s) => s.status === 'degraded');
  res.set('Cache-Control', 'public, max-age=15');
  res.json({
    title: env.PUBLIC_STATUS_TITLE,
    overall: anyDown ? 'major_outage' : anyDegraded ? 'degraded' : 'operational',
    updated_at: new Date().toISOString(),
    services,
    incidents: incidents.filter((i) => ids.includes(i.monitor_id)).map((i) => ({
      id: i.id, service: i.monitor_name, started_at: i.started_at, resolved_at: i.resolved_at, duration_sec: i.duration_sec,
    })),
  });
}));

import { Router } from 'express';
import { env } from '../../config/env';
import { keys, redis } from '../../redis/client';
import { runCheck } from '../../scheduler/runner';
import { resolveSafe, SsrfError } from '../../security/ssrf';
import { parseSslTarget } from '../../probes/ssl';
import { getHistory, latestSsl, recentFromCache, uptimeStats } from '../../services/history';
import { listIncidents } from '../../services/incidents';
import * as svc from '../../services/monitors';
import { ah, HttpError, parseId } from '../middleware/errors';
import { createMonitorSchema, rangeSchema, updateMonitorSchema } from '../validation';

export const monitorsRouter = Router();

/** Reject internal targets at save time too (the probes enforce it again on every check). */
async function assertSafeTarget(type: string, target: string) {
  const host = type === 'http' ? new URL(target).hostname
    : type === 'ssl' ? parseSslTarget(target).host : target;
  try {
    await resolveSafe(host);
  } catch (err) {
    if (err instanceof SsrfError) throw new HttpError(400, `${err.message}. Internal addresses cannot be monitored.`);
    // DNS failures are allowed: the host may simply be down right now, and the check will report it.
  }
}

async function withStats(monitors: svc.Monitor[]) {
  const [s24, s7, s30] = await Promise.all([uptimeStats('24h'), uptimeStats('7d'), uptimeStats('30d')]);
  const idx = (rows: typeof s24) => new Map(rows.map((r) => [r.monitor_id, r]));
  const [m24, m7, m30] = [idx(s24), idx(s7), idx(s30)];
  return Promise.all(monitors.map(async (m) => {
    const [recent, ssl, live] = await Promise.all([recentFromCache(m.id, 30), latestSsl(m.id), redis.hgetall(keys.state(m.id))]);
    return {
      ...m,
      uptime_24h: m24.get(m.id)?.uptime ?? null,
      uptime_7d: m7.get(m.id)?.uptime ?? null,
      uptime_30d: m30.get(m.id)?.uptime ?? null,
      avg_response_ms_24h: m24.get(m.id)?.avg_ms ?? null,
      last_response_ms: live.lastResponseMs ? Number(live.lastResponseMs) : null,
      last_error: live.lastError || null,
      ssl: ssl && { days_left: ssl.ssl_days_left, valid_to: ssl.ssl_valid_to, issuer: ssl.ssl_issuer },
      recent,
    };
  }));
}

monitorsRouter.get('/', ah(async (_req, res) => {
  res.json(await withStats(await svc.listMonitors()));
}));

monitorsRouter.post('/', ah(async (req, res) => {
  const input = createMonitorSchema.parse(req.body);
  if ((await svc.countMonitors()) >= env.MAX_MONITORS) throw new HttpError(400, `Monitor limit reached (${env.MAX_MONITORS})`);
  await assertSafeTarget(input.type, input.target);
  const m = await svc.createMonitor(input);
  res.status(201).json(m);
}));

monitorsRouter.get('/:id', ah(async (req, res) => {
  const m = await svc.getMonitor(parseId(req.params.id as string));
  if (!m) throw new HttpError(404, 'Monitor not found');
  const [full] = await withStats([m]);
  res.json({ ...full, incidents: await listIncidents({ monitorId: m.id, limit: 20 }) });
}));

monitorsRouter.put('/:id', ah(async (req, res) => {
  const id = parseId(req.params.id as string);
  const current = await svc.getMonitor(id);
  if (!current) throw new HttpError(404, 'Monitor not found');
  const input = updateMonitorSchema.parse({ type: current.type, target: current.target, port: current.port, ...req.body });
  if (input.target !== current.target || input.type !== current.type) await assertSafeTarget(input.type!, input.target!);
  res.json(await svc.updateMonitor(id, input));
}));

monitorsRouter.delete('/:id', ah(async (req, res) => {
  if (!(await svc.deleteMonitor(parseId(req.params.id as string)))) throw new HttpError(404, 'Monitor not found');
  res.status(204).end();
}));

monitorsRouter.post('/:id/pause', ah(async (req, res) => {
  const m = await svc.updateMonitor(parseId(req.params.id as string), { is_active: false });
  if (!m) throw new HttpError(404, 'Monitor not found');
  res.json(m);
}));

monitorsRouter.post('/:id/resume', ah(async (req, res) => {
  const m = await svc.updateMonitor(parseId(req.params.id as string), { is_active: true });
  if (!m) throw new HttpError(404, 'Monitor not found');
  res.json(m);
}));

monitorsRouter.post('/:id/check', ah(async (req, res) => {
  const m = await svc.getMonitor(parseId(req.params.id as string));
  if (!m) throw new HttpError(404, 'Monitor not found');
  const out = await runCheck(m);
  if (!out) throw new HttpError(409, 'A check is already running for this monitor');
  res.json(out);
}));

monitorsRouter.get('/:id/history', ah(async (req, res) => {
  const id = parseId(req.params.id as string);
  const range = rangeSchema.parse(req.query.range);
  const [results, stats] = await Promise.all([getHistory(id, range), uptimeStats(range, id)]);
  res.json({ range, stats: stats[0] ?? null, results });
}));

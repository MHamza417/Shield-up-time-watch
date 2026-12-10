import { Router } from 'express';
import { AlertChannel, dispatch, providerStatus } from '../../alerts';
import { query, queryOne } from '../../db/pool';
import { ah, HttpError, parseId } from '../middleware/errors';
import { channelSchema } from '../validation';

export const alertsRouter = Router();

alertsRouter.get('/channels', ah(async (_req, res) => {
  const channels = await query<AlertChannel>('SELECT * FROM alert_channels ORDER BY id');
  res.json({ channels, providers: providerStatus() });
}));

alertsRouter.post('/channels', ah(async (req, res) => {
  const input = channelSchema.parse(req.body);
  const ch = await queryOne<AlertChannel>(
    `INSERT INTO alert_channels (type, destination) VALUES ($1, $2)
     ON CONFLICT (type, destination) DO NOTHING RETURNING *`, [input.type, input.destination]);
  if (!ch) throw new HttpError(409, 'This channel already exists');
  res.status(201).json(ch);
}));

alertsRouter.patch('/channels/:id', ah(async (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const ch = await queryOne<AlertChannel>('UPDATE alert_channels SET enabled = $2 WHERE id = $1 RETURNING *', [parseId(req.params.id as string), enabled]);
  if (!ch) throw new HttpError(404, 'Channel not found');
  res.json(ch);
}));

alertsRouter.delete('/channels/:id', ah(async (req, res) => {
  const rows = await query('DELETE FROM alert_channels WHERE id = $1 RETURNING id', [parseId(req.params.id as string)]);
  if (!rows.length) throw new HttpError(404, 'Channel not found');
  res.status(204).end();
}));

alertsRouter.post('/channels/:id/test', ah(async (req, res) => {
  const ch = await queryOne<AlertChannel>('SELECT * FROM alert_channels WHERE id = $1', [parseId(req.params.id as string)]);
  if (!ch) throw new HttpError(404, 'Channel not found');
  const [r] = await dispatch(
    { type: 'test', monitor: { id: 0, name: 'Test alert', type: 'http', target: 'Shield UptimeWatch', alert_email: null }, message: 'If you can read this, alerts are working.' },
    [ch],
  );
  if (!r.ok) throw new HttpError(502, `Sending failed: ${r.error}`);
  res.json({ ok: true });
}));

alertsRouter.get('/log', ah(async (_req, res) => {
  res.json(await query(
    `SELECT l.*, COALESCE(c.type, 'email') AS channel_type, COALESCE(l.destination, c.destination) AS destination FROM alert_log l
     LEFT JOIN alert_channels c ON c.id = l.channel_id ORDER BY l.sent_at DESC LIMIT 100`));
}));

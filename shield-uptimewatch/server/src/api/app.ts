import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { env } from '../config/env';
import { pool } from '../db/pool';
import { redis } from '../redis/client';
import { listIncidents } from '../services/incidents';
import { requireAdmin, requireAuth } from './middleware/auth';
import { ah, errorHandler } from './middleware/errors';
import { alertsRouter } from './routes/alerts';
import { authRouter } from './routes/auth';
import { monitorsRouter } from './routes/monitors';
import { publicRouter } from './routes/public';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // Render sits behind one proxy; needed for correct client IPs in rate limiting
  app.disable('x-powered-by');
  app.use(helmet());

  const allowed = env.FRONTEND_URL.split(',').map((s) => s.trim().replace(/\/$/, ''));
  app.use(cors({
    origin: (origin, cb) => cb(null, !origin || allowed.includes(origin)),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  }));
  app.use(express.json({ limit: '50kb' }));
  app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));

  // Health check (Render health check + keep-awake pinger)
  app.get('/health', ah(async (_req, res) => {
    const [db, rd] = await Promise.allSettled([pool.query('SELECT 1'), redis.ping()]);
    const ok = db.status === 'fulfilled' && rd.status === 'fulfilled';
    res.status(ok ? 200 : 503).json({ ok, db: db.status === 'fulfilled', redis: rd.status === 'fulfilled', time: new Date().toISOString() });
  }));
  app.get('/', (_req, res) => res.json({ name: 'Shield UptimeWatch API', status: 'ok' }));

  app.use('/api/auth', authRouter);
  app.use('/api/public', publicRouter);
  app.use('/api/monitors', requireAuth, requireAdmin, monitorsRouter);
  app.use('/api/alerts', requireAuth, requireAdmin, alertsRouter);
  app.get('/api/incidents', requireAuth, ah(async (_req, res) => res.json(await listIncidents({ limit: 100 }))));

  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(errorHandler);
  return app;
}

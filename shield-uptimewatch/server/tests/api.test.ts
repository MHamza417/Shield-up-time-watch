import http from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app';
import { env } from '../src/config/env';
import { migrate } from '../src/db/migrate';
import { pool } from '../src/db/pool';
import { runCheck } from '../src/scheduler/runner';
import { dispatch } from '../src/alerts';
import { getMonitor } from '../src/services/monitors';
import { seedAdmin } from '../src/services/users';

const app = createApp();
let token = '';
let target: http.Server;
let targetUp = true;
let targetUrl = '';
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  await migrate();
  await pool.query('TRUNCATE monitors, alert_channels, alert_log, incidents, check_results, users RESTART IDENTITY CASCADE');
  await seedAdmin();
  target = http.createServer((_q, r) => { r.statusCode = targetUp ? 200 : 503; r.end('ok'); });
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
  targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/`;
});

afterAll(async () => {
  target?.close();
  await pool.end();
});

describe('auth', () => {
  it('rejects protected routes without a token', async () => {
    expect((await request(app).get('/api/monitors')).status).toBe(401);
  });
  it('rejects a forged token', async () => {
    const r = await request(app).get('/api/monitors').set('Authorization', 'Bearer abc.def.ghi');
    expect(r.status).toBe(401);
  });
  it('rejects wrong passwords', async () => {
    const r = await request(app).post('/api/auth/login').send({ email: env.ADMIN_EMAIL, password: 'nope' });
    expect(r.status).toBe(401);
  });
  it('logs in the admin', async () => {
    const r = await request(app).post('/api/auth/login').send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD });
    expect(r.status).toBe(200);
    expect(r.body.user.role).toBe('agency_user');
    token = r.body.token;
    expect(token).toBeTruthy();
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.body.user.role).toBe('agency_user');
  });
});

describe('monitors API', () => {
  it('validates input', async () => {
    const r = await request(app).post('/api/monitors').set(auth()).send({ name: '', type: 'http', target: 'javascript:alert(1)' });
    expect(r.status).toBe(400);
    expect(r.body.details.map((d: any) => d.field)).toEqual(expect.arrayContaining(['name', 'target']));
    const invalidEmail = await request(app).post('/api/monitors').set(auth())
      .send({ name: 'Bad email', type: 'http', target: 'https://example.com', alert_email: 'not-an-email' });
    expect(invalidEmail.status).toBe(400);
  });
  it('refuses internal targets (SSRF) by default', async () => {
    const r = await request(app).post('/api/monitors').set(auth())
      .send({ name: 'metadata', type: 'http', target: 'http://169.254.169.254/latest/meta-data' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Blocked/);
  });
  it('creates, checks, detects downtime, and recovers', async () => {
    env.ALLOW_PRIVATE_TARGETS = true;
    const c = await request(app).post('/api/monitors').set(auth())
      .send({ name: 'Local', type: 'http', target: targetUrl, interval_sec: 60, failure_threshold: 2, is_public: true, alert_email: 'owner@example.com' });
    expect(c.status).toBe(201);
    const id = c.body.id;
    expect(c.body.alert_email).toBe('owner@example.com');

    await runCheck((await getMonitor(id))!);
    expect((await getMonitor(id))!.status).toBe('up');

    targetUp = false;
    await runCheck((await getMonitor(id))!);
    expect((await getMonitor(id))!.status).toBe('up'); // 1 failure < threshold: not down yet
    await runCheck((await getMonitor(id))!);
    expect((await getMonitor(id))!.status).toBe('down');

    let d = await request(app).get(`/api/monitors/${id}`).set(auth());
    expect(d.body.incidents[0].resolved_at).toBeNull();

    targetUp = true;
    await runCheck((await getMonitor(id))!);
    d = await request(app).get(`/api/monitors/${id}`).set(auth());
    expect(d.body.status).toBe('up');
    expect(d.body.incidents[0].resolved_at).not.toBeNull();
    expect(d.body.uptime_24h).toBe(50);

    const h = await request(app).get(`/api/monitors/${id}/history?range=24h`).set(auth());
    expect(h.body.results).toHaveLength(4);
    await pool.query(`INSERT INTO alert_channels (type, destination) VALUES ('email', 'shared@example.com')`);
    const monitor = await getMonitor(id);
    const sent = await dispatch({
      type: 'test',
      monitor: { id, name: monitor!.name, type: monitor!.type, target: monitor!.target, alert_email: monitor!.alert_email },
      message: 'Recipient routing test',
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].ok).toBe(false); // The test environment has no SMTP credentials.
    const deliveries = await pool.query('SELECT destination, channel_id FROM alert_log WHERE monitor_id = $1 AND event = $2', [id, 'test']);
    expect(deliveries.rows).toEqual([{ destination: 'owner@example.com', channel_id: null }]);
    env.ALLOW_PRIVATE_TARGETS = false;
  });
});

describe('public status page', () => {
  it('works without auth and does not leak targets or errors', async () => {
    const r = await request(app).get('/api/public/status');
    expect(r.status).toBe(200);
    expect(r.body.services.length).toBeGreaterThan(0);
    const raw = JSON.stringify(r.body);
    expect(raw).not.toContain('127.0.0.1');
    expect(raw).not.toContain('503');
    expect(raw).not.toContain('target');
  });
});

describe('alert channels', () => {
  it('validates phone numbers and emails', async () => {
    expect((await request(app).post('/api/alerts/channels').set(auth()).send({ type: 'email', destination: 'bad' })).status).toBe(400);
    expect((await request(app).post('/api/alerts/channels').set(auth()).send({ type: 'sms', destination: '0300' })).status).toBe(400);
    expect((await request(app).post('/api/alerts/channels').set(auth()).send({ type: 'email', destination: 'ops@example.com' })).status).toBe(201);
  });
});

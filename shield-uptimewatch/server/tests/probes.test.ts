import http from 'http';
import https from 'https';
import { AddressInfo } from 'net';
import forge from 'node-forge';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { parseExpectedStatus } from '../src/probes/http';
import { runProbe, MonitorLike } from '../src/probes';

const base: MonitorLike = {
  type: 'http', target: '', port: null, timeout_ms: 2000, expected_status: '200-399',
  keyword: null, slow_threshold_ms: 1000, ssl_warn_days: 30,
};

let httpServer: http.Server;
let httpUrl = '';
const tlsServers: https.Server[] = [];

function startTls(days: number, notBeforeDaysAgo = 1): Promise<number> {
  // Build a self-signed cert with chosen validity dates (negative days = already expired).
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01' + Math.floor(Math.random() * 1e8).toString(16);
  cert.validity.notBefore = new Date(Date.now() - notBeforeDaysAgo * 864e5);
  cert.validity.notAfter = new Date(Date.now() + days * 864e5);
  const attrs = [{ name: 'commonName', value: 'localhost' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([{
    name: 'subjectAltName',
    altNames: [
      { type: 2, value: 'localhost' },
      { type: 7, ip: '127.0.0.1' },
    ],
  }]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const srv = https.createServer(
    { key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(cert) },
    (_q, r) => r.end('ok'),
  );
  tlsServers.push(srv);
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res((srv.address() as AddressInfo).port)));
}

beforeAll(async () => {
  // Probes refuse private addresses by default; the tests talk to local servers.
  env.ALLOW_PRIVATE_TARGETS = true;
  httpServer = http.createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    if (u.pathname === '/ok') return res.end('hello shield');
    if (u.pathname === '/500') { res.statusCode = 500; return res.end('boom'); }
    if (u.pathname === '/redirect') { res.writeHead(302, { Location: '/ok' }); return res.end(); }
    if (u.pathname === '/loop') { res.writeHead(302, { Location: '/loop' }); return res.end(); }
    if (u.pathname === '/slow') return setTimeout(() => res.end('slow'), 1200);
    if (u.pathname === '/hang') return; // never responds
    res.statusCode = 404; res.end();
  });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  httpUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(() => {
  env.ALLOW_PRIVATE_TARGETS = false;
  httpServer.close();
  tlsServers.forEach((s) => s.close());
});

describe('parseExpectedStatus', () => {
  it('handles ranges and lists', () => {
    const m = parseExpectedStatus('200-299,301');
    expect(m(200)).toBe(true);
    expect(m(301)).toBe(true);
    expect(m(302)).toBe(false);
    expect(m(500)).toBe(false);
  });
});

describe('HTTP probe', () => {
  const probe = (path: string, extra: Partial<MonitorLike> = {}) =>
    runProbe({ ...base, target: httpUrl + path, ...extra });

  it('reports up with response time', async () => {
    const r = await probe('/ok');
    expect(r.status).toBe('up');
    expect(r.httpCode).toBe(200);
    expect(r.responseMs).toBeGreaterThanOrEqual(0);
  });
  it('reports down on HTTP 500', async () => {
    const r = await probe('/500');
    expect(r.status).toBe('down');
    expect(r.error).toMatch(/500/);
  });
  it('follows redirects', async () => {
    expect((await probe('/redirect')).status).toBe('up');
  });
  it('stops redirect loops', async () => {
    const r = await probe('/loop');
    expect(r.status).toBe('down');
    expect(r.error).toMatch(/redirect/i);
  });
  it('checks keywords', async () => {
    expect((await probe('/ok', { keyword: 'shield' })).status).toBe('up');
    expect((await probe('/ok', { keyword: 'missing' })).error).toMatch(/Keyword/);
  });
  it('marks slow responses as degraded', async () => {
    expect((await probe('/slow')).status).toBe('degraded');
  });
  it('times out', async () => {
    const r = await probe('/hang', { timeout_ms: 500 });
    expect(r.status).toBe('down');
    expect(r.error).toMatch(/Timeout/);
  });
  it('reports connection refused', async () => {
    const r = await runProbe({ ...base, target: 'http://127.0.0.1:1' });
    expect(r.status).toBe('down');
    expect(r.error).toMatch(/refused/i);
  });
  it('blocks private targets when not allowed (SSRF)', async () => {
    env.ALLOW_PRIVATE_TARGETS = false;
    const r = await probe('/ok');
    env.ALLOW_PRIVATE_TARGETS = true;
    expect(r.status).toBe('down');
    expect(r.error).toMatch(/Blocked/);
  });
});

describe('TCP probe', () => {
  it('connects to an open port', async () => {
    const port = Number(new URL(httpUrl).port);
    expect((await runProbe({ ...base, type: 'tcp', target: '127.0.0.1', port })).status).toBe('up');
  });
  it('fails on a closed port', async () => {
    expect((await runProbe({ ...base, type: 'tcp', target: '127.0.0.1', port: 1 })).status).toBe('down');
  });
});

describe('SSL probe', () => {
  it('reads certificate details and flags self-signed certs', async () => {
    const port = await startTls(90);
    const r = await runProbe({ ...base, type: 'ssl', target: '127.0.0.1', port });
    expect(r.ssl?.daysLeft).toBeGreaterThanOrEqual(88);
    expect(r.ssl?.authorized).toBe(false);
    expect(r.status).toBe('down');
    expect(r.error).toMatch(/Self-signed/i);
  });
  it('detects expired certificates', async () => {
    const port = await startTls(-3, 10);
    const r = await runProbe({ ...base, type: 'ssl', target: '127.0.0.1', port });
    expect(r.status).toBe('down');
    expect(r.ssl!.daysLeft).toBeLessThan(0);
    expect(r.error).toMatch(/expired/i);
  });
  it('reports soon-to-expire days correctly', async () => {
    const port = await startTls(5);
    const r = await runProbe({ ...base, type: 'ssl', target: `https://127.0.0.1:${port}` });
    expect(r.ssl!.daysLeft).toBeGreaterThanOrEqual(4);
    expect(r.ssl!.daysLeft).toBeLessThanOrEqual(5);
  });
});

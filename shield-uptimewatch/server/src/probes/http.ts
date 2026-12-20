import http from 'http';
import https from 'https';
import { resolveSafe, safeLookup } from '../security/ssrf';
import { MonitorLike, ProbeResult } from './types';

const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 1024 * 1024; // only read 1 MB for keyword search

/** "200-399" | "200,204" | "200-299,301" -> matcher */
export function parseExpectedStatus(spec: string): (code: number) => boolean {
  const parts = spec.split(',').map((s) => s.trim()).filter(Boolean);
  const ranges = parts.map((p) => {
    const [a, b] = p.split('-').map((n) => parseInt(n, 10));
    return [a, Number.isFinite(b) ? b : a] as const;
  });
  return (code) => ranges.some(([a, b]) => code >= a && code <= b);
}

interface RawResponse { code: number; location?: string; body: string; headers: http.IncomingHttpHeaders }

function requestOnce(url: URL, timeoutMs: number, readBody: boolean): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      {
        method: 'GET',
        lookup: safeLookup as any,
        timeout: timeoutMs,
        headers: { 'User-Agent': 'ShieldUptimeWatch/1.0 (+uptime monitor)', Accept: '*/*' },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          if (!readBody) return;
          size += c.length;
          if (size <= MAX_BODY_BYTES) chunks.push(c);
        });
        res.on('end', () =>
          resolve({
            code: res.statusCode ?? 0,
            location: res.headers.location,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers,
          }),
        );
        res.on('error', reject);
        if (!readBody) res.resume();
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Timeout after ${timeoutMs}ms`)));
    req.on('error', reject);
    req.end();
  });
}

export async function httpProbe(m: MonitorLike): Promise<ProbeResult> {
  const start = performance.now();
  try {
    let url = new URL(m.target);
    let res: RawResponse | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error(`Unsupported protocol ${url.protocol}`);
      }

      const remaining = m.timeout_ms - (performance.now() - start);
      if (remaining <= 0) throw new Error(`Timeout after ${m.timeout_ms}ms`);
      // Validate up front too: Node skips the `lookup` hook for IP-literal hosts (e.g. http://169.254.169.254).
      await resolveSafe(url.hostname);
      res = await requestOnce(url, remaining, Boolean(m.keyword));
      if (res.code >= 300 && res.code < 400 && res.location) {
        if (hop === MAX_REDIRECTS) throw new Error(`Too many redirects (>${MAX_REDIRECTS})`);
        url = new URL(res.location, url); // next hop is SSRF-checked again by safeLookup
        continue;
      }
      break;
    }
    const responseMs = Math.round(performance.now() - start);
    const code = res!.code;
    if (!parseExpectedStatus(m.expected_status)(code)) {
      return { status: 'down', responseMs, httpCode: code, error: `Unexpected HTTP status ${code}` };
    }
    if (m.keyword && !res!.body.includes(m.keyword)) {
      return { status: 'down', responseMs, httpCode: code, error: `Keyword "${m.keyword}" not found` };
    }
    if (responseMs > m.slow_threshold_ms) {
      return { status: 'degraded', responseMs, httpCode: code, error: `Slow response (${responseMs}ms)` };
    }
    return { status: 'up', responseMs, httpCode: code };
  } catch (err: any) {
    return { status: 'down', responseMs: null, error: friendlyError(err) };
  }
}

export async function httpAudit(target: string, timeoutMs: number) {
  const start = performance.now();
  let url = new URL(target);
  let res: RawResponse | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await resolveSafe(url.hostname);
    res = await requestOnce(url, timeoutMs - (performance.now() - start), false);
    if (res.code >= 300 && res.code < 400 && res.location) {
      url = new URL(res.location, url);
      continue;
    }
    break;
  }
  const headers = res?.headers ?? {};
  const get = (name: string) => {
    const value = headers[name];
    return Array.isArray(value) ? value.join(', ') : value ?? null;
  };
  const findings = [
    { name: 'HTTPS enabled', pass: url.protocol === 'https:', detail: url.protocol === 'https:' ? 'The audited URL uses HTTPS.' : 'The audited URL does not use HTTPS.' },
    { name: 'Strict-Transport-Security', pass: Boolean(get('strict-transport-security')), detail: get('strict-transport-security') ?? 'Missing HSTS header.' },
    { name: 'Content-Security-Policy', pass: Boolean(get('content-security-policy')), detail: get('content-security-policy') ?? 'Missing Content-Security-Policy header.' },
    { name: 'X-Content-Type-Options', pass: (get('x-content-type-options') ?? '').toLowerCase().includes('nosniff'), detail: get('x-content-type-options') ?? 'Missing X-Content-Type-Options header.' },
    { name: 'X-Frame-Options', pass: Boolean(get('x-frame-options') || get('content-security-policy')?.includes('frame-ancestors')), detail: get('x-frame-options') ?? 'No X-Frame-Options or frame-ancestors directive found.' },
    { name: 'Referrer-Policy', pass: Boolean(get('referrer-policy')), detail: get('referrer-policy') ?? 'Missing Referrer-Policy header.' },
  ];
  const passed = findings.filter((f) => f.pass).length;
  const securityScore = Math.round((passed / findings.length) * 100);
  const responseMs = Math.round(performance.now() - start);
  const performanceScore = responseMs <= 800 ? 100 : responseMs <= 2000 ? 75 : responseMs <= 4000 ? 50 : 25;
  return {
    statusCode: res?.code ?? 0,
    responseMs,
    securityScore,
    performanceScore,
    overallScore: Math.round((securityScore + performanceScore) / 2),
    findings,
  };
}

export function friendlyError(err: any): string {
  const map: Record<string, string> = {
    ECONNREFUSED: 'Connection refused',
    ECONNRESET: 'Connection reset',
    ENOTFOUND: 'Host not found (DNS)',
    EAI_AGAIN: 'DNS lookup timed out',
    EHOSTUNREACH: 'Host unreachable',
    ENETUNREACH: 'Network unreachable',
    ETIMEDOUT: 'Connection timed out',
    CERT_HAS_EXPIRED: 'SSL certificate has expired',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'Self-signed SSL certificate',
    ERR_TLS_CERT_ALTNAME_INVALID: 'SSL certificate hostname mismatch',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'SSL certificate chain incomplete',
    SELF_SIGNED_CERT_IN_CHAIN: 'Untrusted root certificate',
  };
  return (err?.code && map[err.code]) || err?.message || String(err);
}

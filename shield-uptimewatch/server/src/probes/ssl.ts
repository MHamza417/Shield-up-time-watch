import net from 'net';
import tls from 'tls';
import { resolveSafe } from '../security/ssrf';
import { friendlyError } from './http';
import { MonitorLike, ProbeResult, SslInfo } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;
const first = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v);

/** Accepts "example.com", "example.com:8443" or "https://example.com/path". */
export function parseSslTarget(target: string, port?: number | null): { host: string; port: number } {
  if (/^https?:\/\//i.test(target)) {
    const u = new URL(target);
    return { host: u.hostname, port: port ?? (u.port ? Number(u.port) : 443) };
  }
  const [host, p] = target.split(':');
  return { host, port: port ?? (p ? Number(p) : 443) };
}

export function getCertificate(host: string, port: number, timeoutMs: number): Promise<SslInfo> {
  return new Promise((resolve, reject) => {
    resolveSafe(host)
      .then(({ address }) => {
        // rejectUnauthorized:false so we can still READ expired / self-signed certs and report them.
        const socket = tls.connect({
          host: address,
          port,
          ...(net.isIP(host) ? {} : { servername: host }),
          rejectUnauthorized: false,
        });
        const timer = setTimeout(() => {
          socket.destroy();
          reject(new Error(`Timeout after ${timeoutMs}ms`));
        }, timeoutMs);
        socket.once('secureConnect', () => {
          clearTimeout(timer);
          const cert = socket.getPeerCertificate();
          if (!cert || !cert.valid_to) {
            socket.destroy();
            return reject(new Error('No certificate presented'));
          }
          let authorized = socket.authorized;
          let authorizationError = socket.authorizationError ? String(socket.authorizationError) : undefined;
          // Node does not check the hostname when rejectUnauthorized=false; do it ourselves.
          const hostErr = tls.checkServerIdentity(host, cert);
          if (hostErr) {
            authorized = false;
            authorizationError = authorizationError ?? 'ERR_TLS_CERT_ALTNAME_INVALID';
          }
          const validTo = new Date(cert.valid_to);
          socket.end();
          resolve({
            daysLeft: Math.floor((validTo.getTime() - Date.now()) / DAY_MS),
            validTo: validTo.toISOString(),
            validFrom: new Date(cert.valid_from).toISOString(),
            issuer: first(cert.issuer?.O) || first(cert.issuer?.CN) || 'Unknown',
            subject: first(cert.subject?.CN) || host,
            authorized,
            authorizationError,
          });
        });
        socket.once('error', (e) => { clearTimeout(timer); reject(e); });
      })
      .catch(reject);
  });
}

export async function sslProbe(m: MonitorLike): Promise<ProbeResult> {
  const start = performance.now();
  try {
    const { host, port } = parseSslTarget(m.target, m.port);
    const ssl = await getCertificate(host, port, m.timeout_ms);
    const responseMs = Math.round(performance.now() - start);
    if (ssl.daysLeft < 0) {
      return { status: 'down', responseMs, ssl, error: `SSL certificate expired ${-ssl.daysLeft} day(s) ago` };
    }
    if (!ssl.authorized) {
      return { status: 'down', responseMs, ssl, error: `Invalid SSL certificate: ${friendlyError({ code: ssl.authorizationError })}` };
    }
    if (ssl.daysLeft <= m.ssl_warn_days) {
      return { status: 'degraded', responseMs, ssl, error: `SSL certificate expires in ${ssl.daysLeft} day(s)` };
    }
    return { status: 'up', responseMs, ssl };
  } catch (err: any) {
    return { status: 'down', responseMs: null, error: friendlyError(err) };
  }
}

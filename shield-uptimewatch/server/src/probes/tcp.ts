import net from 'net';
import { resolveSafe } from '../security/ssrf';
import { friendlyError } from './http';
import { MonitorLike, ProbeResult } from './types';

/**
 * "Ping" check implemented as a TCP connect.
 * Real ICMP ping needs raw sockets (root/CAP_NET_RAW), which hosts like Render do not give us.
 * A TCP handshake to a port (80/443/22/...) proves the host is reachable and measures latency.
 */
export async function tcpProbe(m: MonitorLike): Promise<ProbeResult> {
  const port = m.port ?? 80;
  const start = performance.now();
  try {
    const { address } = await resolveSafe(m.target);
    await new Promise<void>((resolve, reject) => {
      const socket = net.connect({ host: address, port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`Timeout after ${m.timeout_ms}ms`));
      }, m.timeout_ms);
      socket.once('connect', () => { clearTimeout(timer); socket.end(); resolve(); });
      socket.once('error', (e) => { clearTimeout(timer); reject(e); });
    });
    const responseMs = Math.round(performance.now() - start);
    if (responseMs > m.slow_threshold_ms) {
      return { status: 'degraded', responseMs, error: `Slow connect (${responseMs}ms)` };
    }
    return { status: 'up', responseMs };
  } catch (err: any) {
    return { status: 'down', responseMs: null, error: friendlyError(err) };
  }
}

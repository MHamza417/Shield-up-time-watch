import { httpProbe } from './http';
import { sslProbe } from './ssl';
import { tcpProbe } from './tcp';
import { MonitorLike, ProbeResult } from './types';

export async function runProbe(m: MonitorLike): Promise<ProbeResult> {
  switch (m.type) {
    case 'http': return httpProbe(m);
    case 'tcp': return tcpProbe(m);
    case 'ssl': return sslProbe(m);
    default: return { status: 'down', responseMs: null, error: `Unknown monitor type` };
  }
}
export * from './types';

import dns from 'dns';
import net from 'net';
import { env } from '../config/env';

/**
 * SSRF protection.
 * A monitoring tool makes requests to user-supplied addresses, so an attacker could point it at
 * internal services (localhost Redis, cloud metadata 169.254.169.254, private LAN, etc.).
 * We resolve every hostname and refuse private / reserved addresses. The check runs inside the
 * socket's DNS lookup, so the IP we validate is the IP we connect to (defeats DNS rebinding),
 * and it runs again on every redirect hop.
 */
const blocked = new net.BlockList();
// IPv4
blocked.addSubnet('0.0.0.0', 8, 'ipv4');        // "this" network
blocked.addSubnet('10.0.0.0', 8, 'ipv4');       // private
blocked.addSubnet('100.64.0.0', 10, 'ipv4');    // carrier-grade NAT
blocked.addSubnet('127.0.0.0', 8, 'ipv4');      // loopback
blocked.addSubnet('169.254.0.0', 16, 'ipv4');   // link-local / cloud metadata
blocked.addSubnet('172.16.0.0', 12, 'ipv4');    // private
blocked.addSubnet('192.0.0.0', 24, 'ipv4');     // IETF protocol assignments
blocked.addSubnet('192.168.0.0', 16, 'ipv4');   // private
blocked.addSubnet('198.18.0.0', 15, 'ipv4');    // benchmarking
blocked.addSubnet('224.0.0.0', 4, 'ipv4');      // multicast
blocked.addSubnet('240.0.0.0', 4, 'ipv4');      // reserved + broadcast
// IPv6
blocked.addAddress('::', 'ipv6');               // unspecified
blocked.addAddress('::1', 'ipv6');              // loopback
blocked.addSubnet('fc00::', 7, 'ipv6');         // unique local
blocked.addSubnet('fe80::', 10, 'ipv6');        // link-local
blocked.addSubnet('ff00::', 8, 'ipv6');         // multicast

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfError';
  }
}

export function isBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) return blocked.check(ip, 'ipv4');
  if (net.isIPv6(ip)) {
    // IPv4-mapped IPv6 (::ffff:127.0.0.1 or ::ffff:7f00:1) -> check the embedded IPv4
    const v4 = mappedIpv4(ip);
    if (v4) return isBlockedIp(v4);
    return blocked.check(ip, 'ipv6');
  }
  return true; // not an IP at all -> refuse
}

function mappedIpv4(ip: string): string | null {
  const lower = ip.toLowerCase();
  const dotted = lower.match(/^(?:0{0,4}:){0,4}:?(?:0{0,4}:)?ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const hex = lower.match(/^(?:0{0,4}:){0,4}:?(?:0{0,4}:)?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
    return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
  }
  return null;
}

function privateAllowed(): boolean {
  return env.ALLOW_PRIVATE_TARGETS;
}

/** Resolve a hostname and return a safe IP, or throw SsrfError. */
export async function resolveSafe(hostname: string): Promise<{ address: string; family: number }> {
  const host = hostname.replace(/^\[|\]$/g, ''); // strip IPv6 brackets
  let addrs: dns.LookupAddress[];
  if (net.isIP(host)) {
    addrs = [{ address: host, family: net.isIP(host) }];
  } else {
    try {
      addrs = await dns.promises.lookup(host, { all: true });
    } catch (e: any) {
      throw new Error(`DNS lookup failed for ${host} (${e.code ?? e.message})`);
    }
  }
  if (!addrs.length) throw new Error(`DNS lookup returned no addresses for ${host}`);
  if (!privateAllowed()) {
    const bad = addrs.find((a) => isBlockedIp(a.address));
    if (bad) throw new SsrfError(`Blocked: ${host} resolves to private/reserved address ${bad.address}`);
  }
  return addrs[0];
}

/** Drop-in replacement for dns.lookup for http/https/net/tls `lookup` options. */
export function safeLookup(
  hostname: string,
  options: dns.LookupOptions | number | undefined,
  callback: (...args: any[]) => void,
): void {
  const wantAll = typeof options === 'object' && options?.all;
  resolveSafe(hostname)
    .then(({ address, family }) =>
      wantAll ? callback(null, [{ address, family }]) : callback(null, address, family),
    )
    .catch((err) => callback(err));
}

/** Hostname syntax check (used for tcp/ssl targets). Prevents junk / injection-y values. */
const HOSTNAME_RE = /^(?=.{1,253}$)(?!-)[a-zA-Z0-9-]{1,63}(?<!-)(\.(?!-)[a-zA-Z0-9-]{1,63}(?<!-))*$/;
export function isValidHost(host: string): boolean {
  return net.isIP(host.replace(/^\[|\]$/g, '')) !== 0 || HOSTNAME_RE.test(host);
}

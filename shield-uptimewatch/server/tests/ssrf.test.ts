import { describe, expect, it } from 'vitest';
import { isBlockedIp, isValidHost, resolveSafe, SsrfError } from '../src/security/ssrf';

describe('SSRF guard', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '0.0.0.0', '100.64.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe',
  ])('blocks private/reserved address %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '140.82.112.3', '172.32.0.1', '2606:4700:4700::1111'])(
    'allows public address %s', (ip) => {
      expect(isBlockedIp(ip)).toBe(false);
    });

  it('rejects localhost and metadata endpoints', async () => {
    await expect(resolveSafe('localhost')).rejects.toBeInstanceOf(SsrfError);
    await expect(resolveSafe('169.254.169.254')).rejects.toBeInstanceOf(SsrfError);
    await expect(resolveSafe('[::1]')).rejects.toBeInstanceOf(SsrfError);
  });

  it('validates hostname syntax (blocks injection-style values)', () => {
    expect(isValidHost('example.com')).toBe(true);
    expect(isValidHost('sub.example.co.uk')).toBe(true);
    expect(isValidHost('1.2.3.4')).toBe(true);
    expect(isValidHost('example.com; rm -rf /')).toBe(false);
    expect(isValidHost('-bad.com')).toBe(false);
    expect(isValidHost('a b.com')).toBe(false);
  });
});

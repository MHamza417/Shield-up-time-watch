import { z } from 'zod';
import { env } from '../config/env';
import { isValidHost } from '../security/ssrf';

const STATUS_SPEC = /^\d{3}(-\d{3})?(,\s*\d{3}(-\d{3})?)*$/;

const base = z.object({
  name: z.string().trim().min(1).max(100),
  type: z.enum(['http', 'tcp', 'ssl']),
  target: z.string().trim().min(1).max(2048),
  port: z.coerce.number().int().min(1).max(65535).nullable().optional(),
  interval_sec: z.coerce.number().int().max(2678400).optional(),
  timeout_ms: z.coerce.number().int().min(1000).max(30000).optional(),
  expected_status: z.string().trim().regex(STATUS_SPEC, 'Use e.g. "200-399" or "200,301"').optional(),
  keyword: z.string().max(200).nullable().optional().transform((v) => (v ? v : null)),
  slow_threshold_ms: z.coerce.number().int().min(100).max(60000).optional(),
  ssl_warn_days: z.coerce.number().int().min(1).max(365).optional(),
  failure_threshold: z.coerce.number().int().min(1).max(10).optional(),
  is_active: z.boolean().optional(),
  is_public: z.boolean().optional(),
  alert_email: z.string().trim().email().max(200).nullable().optional(),
});

/** Cross-field rules: target format depends on monitor type. */
function checkTarget(v: { type?: string; target?: string; port?: number | null; interval_sec?: number }, ctx: z.RefinementCtx) {
  if (v.interval_sec !== undefined && v.interval_sec < env.MIN_INTERVAL_SEC) {
    ctx.addIssue({ code: 'custom', path: ['interval_sec'], message: `Minimum interval is ${env.MIN_INTERVAL_SEC} seconds` });
  }
  if (!v.type || !v.target) return;
  if (v.type === 'http') {
    try {
      const u = new URL(v.target);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error();
      if (u.username || u.password) {
        ctx.addIssue({ code: 'custom', path: ['target'], message: 'Credentials in URLs are not allowed' });
      }
    } catch {
      ctx.addIssue({ code: 'custom', path: ['target'], message: 'Enter a full URL starting with http:// or https://' });
    }
  } else if (v.type === 'ssl' && /^https:\/\//i.test(v.target)) {
    try { new URL(v.target); } catch { ctx.addIssue({ code: 'custom', path: ['target'], message: 'Invalid URL' }); }
  } else {
    const host = v.type === 'ssl' ? v.target.split(':')[0] : v.target;
    if (!isValidHost(host)) ctx.addIssue({ code: 'custom', path: ['target'], message: 'Enter a valid hostname or IP (no http://)' });
    if (v.type === 'tcp' && !v.port) ctx.addIssue({ code: 'custom', path: ['port'], message: 'Port is required for TCP checks' });
  }
}

export const createMonitorSchema = base.superRefine(checkTarget).transform((v) => ({
  ...v,
  interval_sec: v.interval_sec ?? (v.type === 'ssl' ? 21600 : 60),
}));
export const updateMonitorSchema = base.partial().superRefine(checkTarget);

export const loginSchema = z.object({
  email: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(200),
});

export const channelSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('email'), destination: z.string().trim().email().max(200) }),
  z.object({ type: z.literal('sms'), destination: z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Use international format, e.g. +923001234567') }),
]);

export const rangeSchema = z.enum(['1h', '24h', '7d', '30d', '90d']).catch('24h');

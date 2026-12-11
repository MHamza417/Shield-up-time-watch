import dotenv from 'dotenv';
import { z } from 'zod';

// Tests get their env from vitest.config.ts only, never from a developer's local .env
if (process.env.NODE_ENV !== 'test') dotenv.config({ quiet: true });

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: bool,
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  ADMIN_EMAIL: z.string().email(),
  ADMIN_PASSWORD: z.string().min(8, 'ADMIN_PASSWORD must be at least 8 characters'),
  FRONTEND_URL: z.string().min(1, 'FRONTEND_URL is required'),

  // Scheduler
  SCHEDULER_ENABLED: z.string().default('true').transform((v) => v !== 'false'),
  SCHEDULER_TICK_CRON: z.string().default('*/15 * * * * *'),
  CHECK_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
  MIN_INTERVAL_SEC: z.coerce.number().int().min(10).default(30),
  MAX_MONITORS: z.coerce.number().int().min(1).default(100),

  // Security: allow monitoring private/internal addresses (off by default = SSRF protection)
  ALLOW_PRIVATE_TARGETS: bool,

  // Email (Brevo SMTP relay)
  SMTP_HOST: z.string().default('smtp-relay.brevo.com'),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  ALERT_FROM_EMAIL: z.string().optional(),
  ALERT_FROM_NAME: z.string().default('Shield UptimeWatch'),

  // SMS (placeholder, not implemented yet)
  SMS_PROVIDER: z.enum(['none', 'twilio']).default('none'),

  PUBLIC_STATUS_TITLE: z.string().default('Shield UptimeWatch Status'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('❌ Invalid environment configuration:');
  for (const issue of parsed.error.issues) console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
  process.exit(1);
}

export const env = parsed.data;
export const emailConfigured = Boolean(env.SMTP_USER && env.SMTP_PASS && env.ALERT_FROM_EMAIL);

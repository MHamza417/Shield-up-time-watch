import { createApp } from './api/app';
import { env, emailConfigured } from './config/env';
import { migrate } from './db/migrate';
import { pool } from './db/pool';
import { redis } from './redis/client';
import { startScheduler, stopScheduler } from './scheduler';
import { seedAdmin } from './services/users';

async function main() {
  await migrate();
  await seedAdmin();
  const server = createApp().listen(env.PORT, () => {
    console.log(`[api] Shield UptimeWatch listening on :${env.PORT} (${env.NODE_ENV})`);
    console.log(`[alerts] email ${emailConfigured ? 'configured (SMTP)' : 'NOT configured — set SMTP_USER/SMTP_PASS/ALERT_FROM_EMAIL'}; sms: ${env.SMS_PROVIDER}`);
  });
  if (env.SCHEDULER_ENABLED) startScheduler();

  const shutdown = async (signal: string) => {
    console.log(`[app] ${signal} received, shutting down`);
    stopScheduler();
    server.close();
    await Promise.allSettled([pool.end(), redis.quit()]);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[app] failed to start', err);
  process.exit(1);
});

import Redis from 'ioredis';
import { env } from '../config/env';

export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 3,
  // Render Key Value / Upstash use rediss:// (TLS); ioredis handles that from the URL.
});
redis.on('error', (err) => console.error('[redis]', err.message));

/** All Redis key names live here so they are easy to find. */
export const keys = {
  state: (id: number) => `uw:monitor:${id}:state`,          // hash: live status
  recent: (id: number) => `uw:monitor:${id}:recent`,        // list: last N results (JSON)
  lock: (id: number) => `uw:lock:check:${id}`,              // check lock (no overlap)
  alertSent: (id: number, tag: string) => `uw:alert:${id}:${tag}`, // dedupe / cooldown
  schedulerLock: 'uw:lock:scheduler-tick',
};

export const RECENT_LIMIT = 100;

/** Acquire a short-lived lock. Returns true if we got it. */
export async function acquireLock(key: string, ttlMs: number): Promise<boolean> {
  const res = await redis.set(key, String(process.pid), 'PX', ttlMs, 'NX');
  return res === 'OK';
}

export async function releaseLock(key: string): Promise<void> {
  await redis.del(key);
}

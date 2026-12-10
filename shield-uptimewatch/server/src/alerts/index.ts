import { query } from '../db/pool';
import { EmailProvider } from './email';
import { SmsProvider } from './sms';
import { renderAlert } from './templates';
import { AlertEvent, AlertProvider } from './types';

const providers: Record<'email' | 'sms', AlertProvider> = {
  email: new EmailProvider(),
  sms: new SmsProvider(),
};

export interface AlertChannel {
  id: number;
  type: 'email' | 'sms';
  destination: string;
  enabled: boolean;
  created_at: string;
}

interface AlertTarget {
  channelId: number | null;
  type: 'email' | 'sms';
  destination: string;
}

export function providerStatus() {
  return { email: providers.email.isConfigured(), sms: providers.sms.isConfigured() };
}

async function sendWithRetry(p: AlertProvider, to: string, msg: ReturnType<typeof renderAlert>, attempts = 3) {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await p.send(to, msg);
    } catch (err) {
      lastErr = err;
      if (String((err as Error).message).includes('not enabled') || String((err as Error).message).includes('not configured')) break;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
    }
  }
  throw lastErr;
}

/** Send an event to its monitor recipient, falling back to shared channels for older monitors. */
export async function dispatch(event: AlertEvent, channels?: AlertChannel[]): Promise<{ channelId: number | null; ok: boolean; error?: string }[]> {
  // An explicit monitor address wins; shared channels remain a fallback for older monitors.
  const targets: AlertTarget[] = channels
    ? channels.map((ch) => ({ channelId: ch.id, type: ch.type, destination: ch.destination }))
    : event.monitor.alert_email
      ? [{ channelId: null, type: 'email', destination: event.monitor.alert_email }]
      : (await query<AlertChannel>('SELECT * FROM alert_channels WHERE enabled ORDER BY id'))
        .filter((ch) => providers[ch.type].isConfigured() || ch.type === 'email')
        .map((ch) => ({ channelId: ch.id, type: ch.type, destination: ch.destination }));
  const msg = renderAlert(event);
  const results = await Promise.all(
    targets.map(async (ch) => {
      const p = providers[ch.type];
      let ok = false;
      let error: string | undefined;
      try {
        await sendWithRetry(p, ch.destination, msg);
        ok = true;
      } catch (err) {
        error = (err as Error).message;
      }
      await query(
        `INSERT INTO alert_log (monitor_id, channel_id, destination, event, message, success, error) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [event.monitor.id > 0 ? event.monitor.id : null, ch.channelId, ch.destination, event.type, msg.subject + ' — ' + event.message, ok, error ?? null],
      );
      if (!ok) console.warn(`[alerts] ${ch.type} -> ${ch.destination} failed: ${error}`);
      return { channelId: ch.channelId, ok, error };
    }),
  );
  if (!targets.length) console.log(`[alerts] no channels configured; event ${event.type} for "${event.monitor.name}" not sent`);
  return results;
}

/** Fire-and-forget so a slow SMTP server never blocks the check loop. */
export function dispatchInBackground(events: AlertEvent[]): void {
  for (const e of events) dispatch(e).catch((err) => console.error('[alerts] dispatch error', err));
}

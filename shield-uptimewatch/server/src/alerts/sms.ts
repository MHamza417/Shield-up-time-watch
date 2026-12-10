import { env } from '../config/env';
import { AlertMessage, AlertProvider } from './types';

/**
 * SMS placeholder. The channel can be saved in the UI, but sending is not implemented yet.
 * To add a provider later (Twilio, etc.): implement send() here and set SMS_PROVIDER.
 * Nothing else in the app needs to change.
 */
export class SmsProvider implements AlertProvider {
  readonly channelType = 'sms' as const;

  isConfigured(): boolean {
    return env.SMS_PROVIDER !== 'none';
  }

  async send(_to: string, _msg: AlertMessage): Promise<void> {
    throw new Error('SMS alerts are not enabled yet (coming soon)');
  }
}

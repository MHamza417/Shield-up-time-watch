import type { Monitor } from '../services/monitors';

export type AlertEventType = 'down' | 'recovery' | 'ssl_expiring' | 'ssl_expired' | 'test';

export interface AlertEvent {
  type: AlertEventType;
  monitor: Pick<Monitor, 'id' | 'name' | 'type' | 'target' | 'alert_email'>;
  message: string;
}

export interface AlertMessage {
  subject: string;
  text: string;
  html: string;
}

/** Every delivery method (email, SMS, ...) implements this. */
export interface AlertProvider {
  readonly channelType: 'email' | 'sms';
  isConfigured(): boolean;
  send(destination: string, msg: AlertMessage): Promise<void>;
}

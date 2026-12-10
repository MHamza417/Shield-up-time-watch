import nodemailer, { Transporter } from 'nodemailer';
import { emailConfigured, env } from '../config/env';
import { AlertMessage, AlertProvider } from './types';

/** SMTP relay via Nodemailer. Credentials come only from environment variables. */
export class EmailProvider implements AlertProvider {
  readonly channelType = 'email' as const;
  private transporter: Transporter | null = null;

  isConfigured(): boolean {
    return emailConfigured;
  }

  private getTransporter(): Transporter {
    if (!this.transporter) {
      this.transporter = nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_PORT === 465,
        requireTLS: env.SMTP_PORT !== 465,
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
        connectionTimeout: 10000,
      });
    }
    return this.transporter;
  }

  async send(to: string, msg: AlertMessage): Promise<void> {
    if (!this.isConfigured()) throw new Error('Email not configured (set SMTP_USER, SMTP_PASS, ALERT_FROM_EMAIL)');
    await this.getTransporter().sendMail({
      from: { name: env.ALERT_FROM_NAME, address: env.ALERT_FROM_EMAIL! },
      to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
    });
  }
}

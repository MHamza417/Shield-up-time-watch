import { AlertEvent, AlertMessage } from './types';

const LABELS: Record<AlertEvent['type'], { emoji: string; title: string; color: string }> = {
  down: { emoji: '🔴', title: 'DOWN', color: '#dc2626' },
  recovery: { emoji: '🟢', title: 'RECOVERED', color: '#16a34a' },
  ssl_expiring: { emoji: '⚠️', title: 'SSL EXPIRING', color: '#d97706' },
  ssl_expired: { emoji: '🔴', title: 'SSL EXPIRED', color: '#dc2626' },
  test: { emoji: '✅', title: 'TEST ALERT', color: '#2563eb' },
};

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function renderAlert(e: AlertEvent): AlertMessage {
  const l = LABELS[e.type];
  const time = new Date().toUTCString();
  const subject = `${l.emoji} [${l.title}] ${e.monitor.name}`;
  const text = `${subject}\n\nMonitor: ${e.monitor.name}\nTarget: ${e.monitor.target}\nDetails: ${e.message}\nTime: ${time}\n\n— Shield UptimeWatch`;
  // All user-controlled values are escaped (monitor names/targets could contain HTML).
  const html = `
  <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden">
    <div style="background:${l.color};color:#fff;padding:16px 20px;font-size:18px;font-weight:bold">${l.emoji} ${l.title}: ${escapeHtml(e.monitor.name)}</div>
    <table style="padding:16px 20px;font-size:14px;color:#111827">
      <tr><td style="color:#6b7280;padding:4px 12px 4px 0">Target</td><td>${escapeHtml(e.monitor.target)}</td></tr>
      <tr><td style="color:#6b7280;padding:4px 12px 4px 0">Type</td><td>${escapeHtml(e.monitor.type.toUpperCase())}</td></tr>
      <tr><td style="color:#6b7280;padding:4px 12px 4px 0">Details</td><td>${escapeHtml(e.message)}</td></tr>
      <tr><td style="color:#6b7280;padding:4px 12px 4px 0">Time</td><td>${time}</td></tr>
    </table>
    <div style="padding:12px 20px;background:#f9fafb;color:#6b7280;font-size:12px">Sent by Shield UptimeWatch</div>
  </div>`;
  return { subject, text, html };
}

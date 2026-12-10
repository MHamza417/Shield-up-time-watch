export type CheckStatus = 'up' | 'down' | 'degraded';

export interface SslInfo {
  daysLeft: number;
  validTo: string;
  validFrom: string;
  issuer: string;
  subject: string;
  authorized: boolean;
  authorizationError?: string;
}

export interface ProbeResult {
  status: CheckStatus;
  responseMs: number | null;
  httpCode?: number;
  error?: string;
  ssl?: SslInfo;
}

export interface MonitorLike {
  type: 'http' | 'tcp' | 'ssl';
  target: string;
  port?: number | null;
  timeout_ms: number;
  expected_status: string;
  keyword?: string | null;
  slow_threshold_ms: number;
  ssl_warn_days: number;
}

export type MonitorType = 'http' | 'tcp' | 'ssl'
export type Status = 'pending' | 'up' | 'down' | 'degraded' | 'paused' | 'unknown'

export interface RecentPoint { t: string; s: string; ms: number | null }

export interface Incident {
  id: number
  monitor_id: number
  monitor_name: string
  started_at: string
  resolved_at: string | null
  cause: string | null
  duration_sec: number
}

export interface Monitor {
  id: number
  name: string
  type: MonitorType
  target: string
  port: number | null
  interval_sec: number
  timeout_ms: number
  expected_status: string
  keyword: string | null
  slow_threshold_ms: number
  ssl_warn_days: number
  failure_threshold: number
  is_active: boolean
  is_public: boolean
  alert_email: string | null
  status: Status
  last_checked_at: string | null
  uptime_24h: number | null
  uptime_7d: number | null
  uptime_30d: number | null
  avg_response_ms_24h: number | null
  last_response_ms: number | null
  last_error: string | null
  ssl: { days_left: number; valid_to: string; issuer: string } | null
  recent: RecentPoint[]
  incidents?: Incident[]
}

export interface CheckResult {
  id: number
  checked_at: string
  status: 'up' | 'down' | 'degraded'
  response_ms: number | null
  http_code: number | null
  error_message: string | null
  ssl_days_left: number | null
}

export interface AlertChannel {
  id: number
  type: 'email' | 'sms'
  destination: string
  enabled: boolean
  created_at: string
}

export interface AlertLogEntry {
  id: number
  event: string
  message: string
  success: boolean
  error: string | null
  sent_at: string
  channel_type: string | null
  destination: string | null
}

export interface PublicStatus {
  title: string
  overall: 'operational' | 'degraded' | 'major_outage'
  updated_at: string
  services: {
    id: number
    name: string
    status: Status
    uptime_24h: number | null
    uptime_90d: number | null
    days: { day: string; total: number; down: number }[]
  }[]
  incidents: { id: number; service: string; started_at: string; resolved_at: string | null; duration_sec: number }[]
}

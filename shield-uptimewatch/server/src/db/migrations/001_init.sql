CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'admin',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS monitors (
  id                 SERIAL PRIMARY KEY,
  name               TEXT NOT NULL,
  type               TEXT NOT NULL CHECK (type IN ('http', 'tcp', 'ssl')),
  target             TEXT NOT NULL,
  port               INTEGER,
  interval_sec       INTEGER NOT NULL DEFAULT 60,
  timeout_ms         INTEGER NOT NULL DEFAULT 10000,
  expected_status    TEXT NOT NULL DEFAULT '200-399',
  keyword            TEXT,
  slow_threshold_ms  INTEGER NOT NULL DEFAULT 2000,
  ssl_warn_days      INTEGER NOT NULL DEFAULT 30,
  failure_threshold  INTEGER NOT NULL DEFAULT 2,
  is_active          BOOLEAN NOT NULL DEFAULT true,
  is_public          BOOLEAN NOT NULL DEFAULT true,
  status             TEXT NOT NULL DEFAULT 'pending',
  last_checked_at    TIMESTAMPTZ,
  next_check_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_monitors_due ON monitors (is_active, next_check_at);

CREATE TABLE IF NOT EXISTS check_results (
  id             BIGSERIAL PRIMARY KEY,
  monitor_id     INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  checked_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  status         TEXT NOT NULL CHECK (status IN ('up', 'down', 'degraded')),
  response_ms    INTEGER,
  http_code      INTEGER,
  error_message  TEXT,
  ssl_days_left  INTEGER,
  ssl_valid_to   TIMESTAMPTZ,
  ssl_issuer     TEXT
);
CREATE INDEX IF NOT EXISTS idx_results_monitor_time ON check_results (monitor_id, checked_at DESC);

CREATE TABLE IF NOT EXISTS incidents (
  id          SERIAL PRIMARY KEY,
  monitor_id  INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  cause       TEXT
);
CREATE INDEX IF NOT EXISTS idx_incidents_monitor ON incidents (monitor_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_one_open ON incidents (monitor_id) WHERE resolved_at IS NULL;

CREATE TABLE IF NOT EXISTS alert_channels (
  id          SERIAL PRIMARY KEY,
  type        TEXT NOT NULL CHECK (type IN ('email', 'sms')),
  destination TEXT NOT NULL,
  enabled     BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (type, destination)
);

CREATE TABLE IF NOT EXISTS alert_log (
  id          BIGSERIAL PRIMARY KEY,
  monitor_id  INTEGER REFERENCES monitors(id) ON DELETE SET NULL,
  channel_id  INTEGER REFERENCES alert_channels(id) ON DELETE SET NULL,
  event       TEXT NOT NULL,
  message     TEXT NOT NULL,
  success     BOOLEAN NOT NULL,
  error       TEXT,
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

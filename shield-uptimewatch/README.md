# 🛡️ Shield AuditReport

Uptime & SSL certificate monitoring for websites and servers. It runs scheduled checks, tracks
response times, detects downtime and upcoming certificate expiry, sends email alerts, and shows live
health on an admin dashboard and a public status page.

**Stack:** Node.js + TypeScript · Express · node-cron · PostgreSQL · React (Vite + TypeScript) · Tailwind · Recharts · SMTP (email)

**Current production URLs:** Frontend: `https://web-fs2b83vk5-m-hamza2.vercel.app` · API: `https://shield-up-time-watch.onrender.com`

Use the stable Production domain shown under Vercel **Settings → Domains** for Render's `FRONTEND_URL`.
Per-deployment Vercel URLs can change; multiple allowed origins can be comma-separated.

---

## Features

| Area | What it does |
|---|---|
| **Checks** | **HTTP(S)** (status code, response time, keyword, redirects), **TCP/"ping"** (port reachability + latency), **SSL** (days to expiry, issuer, expired / self-signed / hostname-mismatch detection) |
| **Scheduler** | One `node-cron` tick (every 15s) claims due monitors atomically from Postgres and runs them with a concurrency limit. Each monitor has its own interval (30s – 12h). |
| **Anti-flapping** | A monitor is marked DOWN only after N consecutive failures (configurable), with a fast re-check in between. |
| **Incidents** | Opened automatically on UP→DOWN, closed on DOWN→UP, with duration. |
| **Alerts** | Per-monitor email recipient on: down, recovery, SSL expiring (30/14/7/3/1 days — once each), SSL expired. Configure one SMTP sender in the backend; delivery retries with backoff and every attempt is logged. Shared email channels remain a fallback for monitors without a recipient. **SMS**: channel can be saved, sending is a placeholder (“coming soon”). |
| **Dashboard** | Live status cards (auto-refresh 5s), uptime 24h/7d/30d, response-time chart, check log, incidents, SSL details, pause/resume/check-now. |
| **Status page** | Public `/status` page with overall banner, 90-day uptime bars and recent incidents — **never exposes URLs, IPs or error details**. |
| **Audit reports** | Monthly/on-demand Lighthouse + TLS + security-header audits, configurable 0–100 scores, six-to-twelve-month trends, branded PDF downloads, and isolated client logins. |
| **Storage** | PostgreSQL = monitors, live state, recent history, incidents, alert log, and alert de-duplication. |

## Security (Cyber Security domain)

An uptime monitor makes server-side requests to user-supplied addresses, which makes it a classic
**SSRF** target. Protections built in:

1. **SSRF guard** (`server/src/security/ssrf.ts`): every hostname is resolved and **private/reserved ranges are refused** —
   `127.0.0.0/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16` (cloud metadata), `100.64/10`, `0/8`, multicast, `::1`, `fc00::/7`, `fe80::/10`, and IPv4-mapped IPv6 (`::ffff:127.0.0.1`, `::ffff:7f00:1`).
   The check runs inside the socket's DNS lookup, so the validated IP **is** the connected IP (defeats DNS rebinding), and again on **every redirect hop**.
   *(A bypass found during development — Node skips the lookup hook for IP-literal URLs like `http://169.254.169.254` — is fixed and covered by tests.)*
2. **No command injection**: "ping" is a TCP connect in pure Node — no shell, no `exec`. Hostnames are validated with a strict regex.
3. **Abuse limits**: minimum check interval, max monitors, timeouts, max 5 redirects, 1 MB body read cap.
4. **Auth**: bcrypt (cost 12), JWT (HS256, 12h, issuer-checked), timing-safe login (dummy hash for unknown emails), login rate limit (10 / 15 min / IP).
5. **API hardening**: `helmet` security headers, strict CORS allow-list, `zod` validation on all input, 50 KB body limit, global rate limit, no stack traces in production.
6. **Secrets** only in environment variables; `.env` is git-ignored; Postgres is internal-only on Render.
7. **Email HTML escaping** of all user-controlled values (monitor names/targets) in alert templates.
8. **Public status page** returns only names, status and uptime.

## Project structure

```
shield-uptimewatch/
├── render.yaml              Render Blueprint (API + Postgres + Key Value)
├── docker-compose.yml       Local Postgres + API services
├── server/                  Backend (Node + TypeScript)
│   ├── src/
│   │   ├── index.ts         Entry: migrate → seed admin → API → scheduler
│   │   ├── config/env.ts    Validated environment config
│   │   ├── db/              pg pool, migration runner, SQL migrations
│   │   ├── probes/          http.ts, tcp.ts, ssl.ts
│   │   ├── security/ssrf.ts SSRF guard
│   │   ├── scheduler/       node-cron tick, concurrency limiter, check runner
│   │   ├── services/        monitors, history/uptime, incidents, evaluator, users
│   │   ├── alerts/          SMTP email, SMS placeholder, templates, dispatcher
│   │   └── api/             Express app, routes, auth, validation, errors
│   └── tests/               Vitest: SSRF, probes (local HTTP/TLS servers), API integration
├── python-backend/          FastAPI audit API, Celery worker/beat, Lighthouse proxy, PDF reports
└── web/                     Frontend (React + Vite + TypeScript)
    ├── vercel.json          SPA rewrites + security headers
    └── src/pages/           Login, Dashboard, MonitorForm, MonitorDetail, Incidents, Alerts, StatusPage
```

---

## Run locally

Requirements: Node 20+, and Postgres (via Docker or installed locally).

```bash
# 1. Database
docker compose up -d postgres

# 2. Agency API
cd server
cp .env.example .env        # then edit ADMIN_PASSWORD, JWT_SECRET and SMTP settings for your provider
npm install
npm run dev                 # http://localhost:4000  (migrations run automatically)

# 3. Audit API, worker, and monthly scheduler (new terminal, project root)
cp python-backend/.env.example python-backend/.env
# Set JWT_SECRET to exactly the same value as server/.env
docker compose up -d --build audit-api audit-worker audit-beat

# 4. Frontend (new terminal)
cd web
cp .env.example .env
# Set VITE_API_URL=http://localhost:4000 and VITE_AUDIT_API_URL=http://localhost:8000
npm install
npm run dev                 # http://localhost:5173
```

Log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `server/.env`.

### Run locally on Windows without Docker

Install PostgreSQL locally, create the `uptimewatch` database (for example in pgAdmin),
and start PostgreSQL on `localhost` (port `5432`).

Set `server/.env` to use the local database, and set
`FRONTEND_URL=http://localhost:5173,http://localhost:5174`. In
`python-backend/.env`, use the same PostgreSQL database, set
`FRONTEND_ORIGINS=http://localhost:5173,http://localhost:5174`, and copy the exact
`JWT_SECRET` from `server/.env`. In `web/.env`, set `VITE_API_URL=http://localhost:4000`
and `VITE_AUDIT_API_URL=http://localhost:8000`. Do not commit any `.env` file.

Run each app/service in a separate PowerShell terminal:

```powershell
# Agency API
cd server
npm install
npm run dev

# Audit API (Python 3.11+)
cd python-backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
npm install
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000

# Celery worker
cd python-backend
.\.venv\Scripts\celery.exe -A app.celery_app:celery_app worker --loglevel=info --concurrency=1

# Monthly scheduler
cd python-backend
.\.venv\Scripts\celery.exe -A app.celery_app:celery_app beat --loglevel=info

# Frontend (use --port 5174 if that is your configured Vite port)
cd web
npm install
npm run dev -- --port 5174
```

The Lighthouse runner also requires Node.js `22.19` or later and Chrome/Chromium.
The Node API runs database migrations automatically. Keep the API, worker, and Beat
processes running while using audits and scheduled jobs.

> **Local demo tip:** to monitor things on your own machine (localhost servers), set `ALLOW_PRIVATE_TARGETS=true`
> in `server/.env`. Keep it **false** in production — that is the SSRF protection.

### Python audit foundation

The Python/FastAPI + Celery services run alongside the existing Node.js API. The Python API uses
the same JWT secret as `server/.env`. Copy that value into `python-backend/.env` as `JWT_SECRET`
before starting the services. Agency users can register authorized public websites, create client
accounts, assign sites, and queue on-demand audits. Client accounts use the existing login page and
are routed to `/client/reports`. The API filters sites, audit history, trends, and PDF operations by
the authenticated client account; client A cannot fetch client B's records by changing an ID.
The worker checks TLS certificate trust/expiry, six security headers, and Lighthouse performance,
then stores each result with its request for later history/reporting. The Lighthouse browser is
restricted to the registered hostname through a local proxy that re-resolves and pins every
connection to public IPs; cross-host redirects and subresources are blocked.

Scores use the weights in `python-backend/app/scoring_constants.py`: Lighthouse performance 40%,
SSL 30%, and applicable security headers 30%. Header score is the pass percentage across applicable
checks; plain HTTP receives an SSL score of 0. If Lighthouse or another required component is
unavailable, the overall score and grade are left unavailable rather than showing a misleading
partial total. Grades are A (90–100), B (80–89), C (70–79), D (60–69), and F (below 60).
The trend endpoint returns 6–12 calendar months and uses the latest completed audit in each month;
months without a completed audit are returned with null scores. Month-over-month change is only
shown when both adjacent calendar months have a score.

Celery Beat queues a monthly audit for every authorized registered website on the 1st of each month
at 9:00 AM Pakistan time (`Asia/Karachi`). A database uniqueness constraint prevents duplicate
monthly requests; on-demand audits remain available at any time.
The **Settings** page lets agency admins set the PDF company name, primary color, and optional PNG/JPEG
logo (maximum 1 MB). Completed reports can be generated asynchronously by Celery from the **Audit
Reports** page. PDFs include the audit scores, Lighthouse metrics, TLS/security-header findings,
previous-month score changes, and recommendations; the generated bytes are stored in PostgreSQL so
they persist across service restarts. Agency users can generate reports from **Audit Reports**;
clients can download completed PDFs for their own sites from `/client/reports`.

Python service environment:

| Variable | Required value |
|---|---|
| `DATABASE_URL` | Same PostgreSQL database used by the Node API |
| `JWT_SECRET` | Exact same secret as `server/.env`; never commit it |
| `FRONTEND_ORIGINS` | Comma-separated exact frontend origins, e.g. `http://localhost:5173,http://localhost:5174` |

Copy `python-backend/.env.example` to `python-backend/.env`, then set the values above. These
services read this file from Docker Compose; keep `.env` files out of version control.
For local frontend development, set `VITE_API_URL=http://localhost:4000` and
`VITE_AUDIT_API_URL=http://localhost:8000` in `web/.env`. For a hosted frontend, point
`VITE_AUDIT_API_URL` at the Python API and set `FRONTEND_ORIGINS` to the exact frontend origin.

```bash
docker compose up -d --build audit-api audit-worker audit-beat
```

The health endpoint is `http://localhost:8000/health`; API docs are at `http://localhost:8000/docs`.
In the agency UI, create client accounts under **Clients**, then register each authorized public
site from **Audit Reports** and assign its owner. Only sites the agency owns or is authorized to
test should be registered; private/internal IP addresses remain blocked. Use **Run now** for an
on-demand audit; the monthly Beat schedule queues every authorized site on the 1st at 9:00 AM
Pakistan time. The frontend `VITE_AUDIT_API_URL` defaults to `http://localhost:8000`; set it to the
Python API origin for deployment and add the exact frontend origin to `FRONTEND_ORIGINS`.

To run the Python tests:

```bash
docker compose run --rm -v ./python-backend:/app audit-worker python -m pytest -q
```

If you later deploy, create a Python web service for the API, a background worker, and one Celery
Beat worker, all using `python-backend/Dockerfile`. Chromium and Node.js are required by the
self-hosted Lighthouse runner. Use the Dockerfile's default API command for the web service; set the
worker command to `celery -A app.celery_app:celery_app worker --loglevel=info --concurrency=1` and
the Beat command to `celery -A app.celery_app:celery_app beat --loglevel=info`. Configure the
environment variables above using the existing PostgreSQL database; set Vercel's
`VITE_AUDIT_API_URL` to the Python API URL. Run exactly one Beat service. Lighthouse requires a
worker instance with enough memory to run Chromium.

### Tests

The Node API integration suite truncates its database tables. Always point it at a disposable test-only
database, never production or shared data. The Vitest config supports `TEST_DATABASE_URL`:

```powershell
cd server
$env:TEST_DATABASE_URL="postgres://postgres:postgres@localhost:5432/uptimewatch_test"
npm test                      # 46 tests: SSRF, probes, API, down/recovery flow
```

---

## Deploy: backend on Render, frontend on Vercel

Both Render and Vercel deploy from a Git repository. Create a **private** GitHub/GitLab repo yourself and push this folder.

### 1. Brevo (email) — 5 min
1. Create a free account at brevo.com.
2. **Senders, Domains & Dedicated IPs → Senders → Add a sender** and verify the email you'll send from.
3. **SMTP & API → SMTP tab**: note the **SMTP login** and click **Generate a new SMTP key**.
   These become `SMTP_USER` and `SMTP_PASS`. (The SMTP key is *not* your account password.)

### 2. Backend on Render
1. Render dashboard → **New → Blueprint** → select your repo. Render reads `render.yaml` and creates:
   `shield-uptimewatch-api` (web service) and `shield-uptimewatch-db` (Postgres).
2. Fill in the prompted values:
   - `ADMIN_EMAIL`, `ADMIN_PASSWORD` (8+ chars)
   - `FRONTEND_URL` = `https://web-fs2b83vk5-m-hamza2.vercel.app` (no trailing slash)
   - `SMTP_USER`, `SMTP_PASS`, `ALERT_FROM_EMAIL` (the verified Brevo sender)
   - `JWT_SECRET` is generated automatically.
3. Deploy. Open `https://shield-up-time-watch.onrender.com/health` → should show `{"ok":true,"db":true}`.

### 3. Frontend on Vercel
1. Vercel → **Add New → Project** → import the repo.
2. **Root Directory: `web`** (framework preset: Vite is detected automatically).
3. Environment variable: `VITE_API_URL` = `https://shield-up-time-watch.onrender.com` (no trailing slash).
4. Deploy, then set the Vercel URL in Render's `FRONTEND_URL` and redeploy the API (CORS only allows that origin).
   Several origins can be given comma-separated.

### 4. Keep the free Render service awake ⚠️
Render's **free** web service sleeps after ~15 minutes without traffic, and **while asleep no checks run**.
For a demo, create a free job at **cron-job.org** (or UptimeRobot) that calls
`https://shield-up-time-watch.onrender.com/health` **every 10 minutes**. For real use, switch the service to the paid
**Starter** plan, which never sleeps.

Other free-tier notes: Render free Postgres expires after ~30 days (point `DATABASE_URL` at a free **Neon**
database to keep data; set `DATABASE_SSL=true` if using its external URL). PostgreSQL is the sole
persistent data store in this application.

### Deploy without Render's Node build (optional)
`server/Dockerfile` builds a production image (`docker build -t you/shield-api ./server`) that can be pushed to
Docker Hub and deployed on Render as an "Existing Image" service.

---

## API overview

| Method | Path | Auth |
|---|---|---|
| POST | `/api/auth/login` | — |
| GET | `/api/auth/me` | ✔ |
| GET/POST | `/api/monitors` | admin |
| GET/PUT/DELETE | `/api/monitors/:id` | admin |
| POST | `/api/monitors/:id/check` · `/pause` · `/resume` | admin |
| GET | `/api/monitors/:id/history?range=1h\|24h\|7d\|30d\|90d` | admin |
| GET | `/api/sites/:site_id/trends?months=6..12` | admin |
| GET | `/api/incidents` | ✔ |
| GET/POST | `/api/alerts/channels` · PATCH/DELETE `/:id` · POST `/:id/test` | admin |
| GET | `/api/alerts/log` | admin |
| GET | `/api/public/status` | — (public, sanitized) |
| GET | `/health` | — |

## Demo script (5 minutes)

1. Log in → dashboard is empty. Add **HTTP** `https://github.com`, **SSL** `github.com`, **TCP** `github.com:443`; enter an alert recipient email for each monitor.
2. Show cards turning green, response-time sparkline, SSL days left.
3. Add an alert email to a monitor → configure the SMTP sender → send a test email.
4. Add an HTTP monitor for a URL that returns an error (e.g. `https://httpbin.org/status/503`) → after 2 failed checks it goes **DOWN**, an incident opens and an alert email arrives.
5. Try adding `http://169.254.169.254/latest/meta-data` → **blocked by the SSRF guard**. (Talking point.)
6. Open `/status` → public page with uptime bars, no URLs exposed.

## Limitations / future work
- SMS sending (provider interface is ready in `server/src/alerts/sms.ts`).
- Real ICMP ping (needs raw-socket privileges not available on Render) — TCP connect is used instead.
- Checks run from a single region; multi-region confirmation would reduce false positives.
- Hourly/daily roll-up tables for long-term history (raw checks are kept 30 days).
- Single admin user; roles/multi-user can be added on the existing `users.role` column.

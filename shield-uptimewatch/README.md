# 🛡️ Shield UptimeWatch

Uptime & SSL certificate monitoring for websites and servers. It runs scheduled checks, tracks
response times, detects downtime and upcoming certificate expiry, sends email alerts, and shows live
health on an admin dashboard and a public status page.

**Stack:** Node.js + TypeScript · Express · node-cron · Redis · PostgreSQL · React (Vite + TypeScript) · Tailwind · Recharts · SMTP (email)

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
| **Storage** | PostgreSQL = monitors, full check history, incidents, alert log. Redis = live state, recent results cache, locks, alert de-duplication. |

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
6. **Secrets** only in environment variables; `.env` is git-ignored; Redis and Postgres are internal-only on Render (`ipAllowList: []`).
7. **Email HTML escaping** of all user-controlled values (monitor names/targets) in alert templates.
8. **Public status page** returns only names, status and uptime.

## Project structure

```
shield-uptimewatch/
├── render.yaml              Render Blueprint (API + Postgres + Key Value)
├── docker-compose.yml       Local Postgres + Redis + API
├── server/                  Backend (Node + TypeScript)
│   ├── src/
│   │   ├── index.ts         Entry: migrate → seed admin → API → scheduler
│   │   ├── config/env.ts    Validated environment config
│   │   ├── db/              pg pool, migration runner, SQL migrations
│   │   ├── redis/           Redis client + key names + locks
│   │   ├── probes/          http.ts, tcp.ts, ssl.ts
│   │   ├── security/ssrf.ts SSRF guard
│   │   ├── scheduler/       node-cron tick, concurrency limiter, check runner
│   │   ├── services/        monitors, history/uptime, incidents, evaluator, users
│   │   ├── alerts/          SMTP email, SMS placeholder, templates, dispatcher
│   │   └── api/             Express app, routes, auth, validation, errors
│   └── tests/               Vitest: SSRF, probes (local HTTP/TLS servers), API integration
└── web/                     Frontend (React + Vite + TypeScript)
    ├── vercel.json          SPA rewrites + security headers
    └── src/pages/           Login, Dashboard, MonitorForm, MonitorDetail, Incidents, Alerts, StatusPage
```

---

## Run locally

Requirements: Node 20+, and Postgres + Redis (via Docker or installed locally).

```bash
# 1. Database + Redis
docker compose up -d postgres redis

# 2. Backend
cd server
cp .env.example .env        # then edit ADMIN_PASSWORD, JWT_SECRET and SMTP settings for your provider
npm install
npm run dev                 # http://localhost:4000  (migrations run automatically)

# 3. Frontend (new terminal)
cd web
cp .env.example .env
# For local development against the local API, set VITE_API_URL=http://localhost:4000
npm install
npm run dev                 # http://localhost:5173
```

Log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `server/.env`.

> **Local demo tip:** to monitor things on your own machine (localhost servers), set `ALLOW_PRIVATE_TARGETS=true`
> in `server/.env`. Keep it **false** in production — that is the SSRF protection.

### Tests

```bash
cd server
createdb uptimewatch_test     # once (or: psql -c "CREATE DATABASE uptimewatch_test")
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
   `shield-uptimewatch-api` (web service), `shield-uptimewatch-db` (Postgres), `shield-uptimewatch-redis` (Key Value).
2. Fill in the prompted values:
   - `ADMIN_EMAIL`, `ADMIN_PASSWORD` (8+ chars)
   - `FRONTEND_URL` = `https://web-fs2b83vk5-m-hamza2.vercel.app` (no trailing slash)
   - `SMTP_USER`, `SMTP_PASS`, `ALERT_FROM_EMAIL` (the verified Brevo sender)
   - `JWT_SECRET` is generated automatically.
3. Deploy. Open `https://shield-up-time-watch.onrender.com/health` → should show `{"ok":true,"db":true,"redis":true}`.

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
database to keep data; set `DATABASE_SSL=true` if using its external URL). Render free Key Value is not
persistent — that's fine, Redis only holds live/cache data; history lives in Postgres.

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

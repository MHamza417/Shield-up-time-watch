import { Link } from 'react-router-dom'
import { api } from '../api/client'
import type { Monitor } from '../api/types'
import { Sparkline } from '../components/Sparkline'
import { Button, Card, Empty, ErrorBox, Spinner, Stat, StatusBadge, StatusDot } from '../components/ui'
import { usePoll } from '../hooks/usePoll'
import { intervalLabel, ms, pct, timeAgo, TYPE_LABEL } from '../lib'

export default function Dashboard() {
  const { data, error, loading } = usePoll(() => api<Monitor[]>('/api/monitors'), 5000)
  const monitors = data ?? []
  const count = (s: string) => monitors.filter((m) => m.status === s).length
  const withUptime = monitors.filter((m) => m.uptime_24h !== null)
  const avgUptime = withUptime.length ? withUptime.reduce((a, m) => a + m.uptime_24h!, 0) / withUptime.length : null
  const sslSoon = monitors.filter((m) => m.ssl && m.ssl.days_left <= m.ssl_warn_days).length

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Dashboard</h1>
          <p className="text-sm text-slate-500">Live health of all monitored targets · refreshes every 5s</p>
        </div>
        <Link to="/monitors/new"><Button>+ Add monitor</Button></Link>
      </div>

      <ErrorBox message={error} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Monitors" value={monitors.length} hint={`${count('paused')} paused`} />
        <Stat label="Up" value={count('up')} tone="text-emerald-600" />
        <Stat label="Down" value={count('down')} tone={count('down') ? 'text-red-600' : 'text-slate-900'} />
        <Stat label="Avg uptime 24h" value={pct(avgUptime)} />
        <Stat label="SSL expiring" value={sslSoon} tone={sslSoon ? 'text-amber-600' : 'text-slate-900'} hint="within warning window" />
      </div>

      {loading && !data ? (
        <div className="flex justify-center py-12"><Spinner /></div>
      ) : monitors.length === 0 ? (
        <Empty title="No monitors yet">
          Add your first website, server or SSL certificate to start monitoring.
          <div className="mt-4"><Link to="/monitors/new"><Button>+ Add monitor</Button></Link></div>
        </Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {monitors.map((m) => (
            <Link key={m.id} to={`/monitors/${m.id}`}>
              <Card className={`p-4 transition hover:border-teal-300 hover:shadow-md ${m.status === 'down' ? 'border-red-300' : ''}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <StatusDot status={m.status} />
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{m.name}</div>
                      <div className="truncate text-xs text-slate-500">
                        {TYPE_LABEL[m.type]} · {m.target}{m.port ? `:${m.port}` : ''} · every {intervalLabel(m.interval_sec)}
                      </div>
                    </div>
                  </div>
                  <StatusBadge status={m.status} />
                </div>
                <div className="mt-3"><Sparkline points={m.recent} /></div>
                <div className="mt-3 grid grid-cols-4 gap-2 text-xs">
                  <div><div className="text-slate-400">Uptime 24h</div><div className="font-medium">{pct(m.uptime_24h)}</div></div>
                  <div><div className="text-slate-400">Response</div><div className="font-medium">{ms(m.last_response_ms)}</div></div>
                  <div>
                    <div className="text-slate-400">SSL</div>
                    <div className={`font-medium ${m.ssl && m.ssl.days_left <= m.ssl_warn_days ? 'text-amber-600' : ''} ${m.ssl && m.ssl.days_left < 0 ? 'text-red-600' : ''}`}>
                      {m.ssl ? (m.ssl.days_left < 0 ? 'Expired' : `${m.ssl.days_left}d left`) : '—'}
                    </div>
                  </div>
                  <div><div className="text-slate-400">Checked</div><div className="font-medium">{timeAgo(m.last_checked_at)}</div></div>
                </div>
                {m.last_error && m.status !== 'up' && (
                  <div className={`mt-2 truncate rounded px-2 py-1 text-xs ${m.status === 'down' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'}`}>{m.last_error}</div>
                )}
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}

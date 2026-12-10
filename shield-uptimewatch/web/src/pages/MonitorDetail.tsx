import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api } from '../api/client'
import type { CheckResult, Monitor } from '../api/types'
import { Button, Card, ErrorBox, Spinner, Stat, StatusBadge } from '../components/ui'
import { usePoll } from '../hooks/usePoll'
import { duration, intervalLabel, ms, pct, timeAgo, TYPE_LABEL } from '../lib'

const RANGES = ['1h', '24h', '7d', '30d'] as const

export default function MonitorDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [range, setRange] = useState<(typeof RANGES)[number]>('24h')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const mon = usePoll(() => api<Monitor>(`/api/monitors/${id}`), 5000, [id])
  const hist = usePoll(
    () => api<{ stats: { uptime: number; avg_ms: number; total: number } | null; results: CheckResult[] }>(`/api/monitors/${id}/history?range=${range}`),
    10000, [id, range],
  )

  async function act(path: string, method = 'POST') {
    setBusy(true); setActionError(null)
    try {
      await api(path, { method })
      await Promise.all([mon.reload(), hist.reload()])
    } catch (e) { setActionError((e as Error).message) } finally { setBusy(false) }
  }

  async function remove() {
    if (!confirm('Delete this monitor and all its history?')) return
    await act(`/api/monitors/${id}`, 'DELETE')
    navigate('/')
  }

  const m = mon.data
  if (mon.loading && !m) return <div className="flex justify-center py-12"><Spinner /></div>
  if (!m) return <ErrorBox message={mon.error ?? 'Monitor not found'} />

  const results = hist.data?.results ?? []
  // Break the line where checks are missing (e.g. server was asleep) instead of drawing a fake curve.
  const chart: { t: number; ms: number | null }[] = []
  for (const r of results) {
    const t = new Date(r.checked_at).getTime()
    const prev = chart[chart.length - 1]
    if (prev && t - prev.t > m.interval_sec * 1000 * 3) chart.push({ t: prev.t + 1, ms: null })
    chart.push({ t, ms: r.status === 'down' ? null : r.response_ms })
  }
  const fmtTime = (t: number) => range === '1h' || range === '24h'
    ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' })

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/" className="text-sm text-slate-500 hover:text-teal-700">← Dashboard</Link>
          <div className="mt-1 flex items-center gap-3">
            <h1 className="text-2xl font-semibold">{m.name}</h1>
            <StatusBadge status={m.status} />
          </div>
          <p className="mt-0.5 break-all text-sm text-slate-500">
            {TYPE_LABEL[m.type]} · {m.target}{m.port ? `:${m.port}` : ''} · every {intervalLabel(m.interval_sec)} · last check {timeAgo(m.last_checked_at)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => act(`/api/monitors/${id}/check`)}>Check now</Button>
          {m.is_active
            ? <Button variant="secondary" disabled={busy} onClick={() => act(`/api/monitors/${id}/pause`)}>Pause</Button>
            : <Button variant="secondary" disabled={busy} onClick={() => act(`/api/monitors/${id}/resume`)}>Resume</Button>}
          <Link to={`/monitors/${id}/edit`}><Button variant="secondary">Edit</Button></Link>
          <Button variant="danger" disabled={busy} onClick={remove}>Delete</Button>
        </div>
      </div>

      <ErrorBox message={actionError} />
      {m.last_error && m.status !== 'up' && (
        <div className={`rounded-lg border px-4 py-3 text-sm ${m.status === 'down' ? 'border-red-200 bg-red-50 text-red-700' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
          <span className="font-semibold">Last check: </span>{m.last_error}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Uptime 24h" value={pct(m.uptime_24h)} />
        <Stat label="Uptime 7d" value={pct(m.uptime_7d)} />
        <Stat label="Uptime 30d" value={pct(m.uptime_30d)} />
        <Stat label="Avg response 24h" value={ms(m.avg_response_ms_24h)} />
        <Stat label="Last response" value={ms(m.last_response_ms)} />
      </div>

      {m.ssl && (
        <Card className="flex flex-wrap items-center gap-x-8 gap-y-2 p-4">
          <div>
            <div className="text-xs uppercase tracking-wide text-slate-500">SSL certificate</div>
            <div className={`text-lg font-semibold ${m.ssl.days_left < 0 ? 'text-red-600' : m.ssl.days_left <= m.ssl_warn_days ? 'text-amber-600' : 'text-emerald-600'}`}>
              {m.ssl.days_left < 0 ? `Expired ${-m.ssl.days_left} days ago` : `${m.ssl.days_left} days left`}
            </div>
          </div>
          <div className="text-sm"><span className="text-slate-500">Expires:</span> {new Date(m.ssl.valid_to).toLocaleString()}</div>
          <div className="text-sm"><span className="text-slate-500">Issuer:</span> {m.ssl.issuer}</div>
          <div className="text-sm"><span className="text-slate-500">Warns at:</span> {m.ssl_warn_days} days</div>
        </Card>
      )}

      <Card className="p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="font-semibold">Response time</div>
          <div className="flex gap-1 rounded-lg bg-slate-100 p-1">
            {RANGES.map((r) => (
              <button key={r} onClick={() => setRange(r)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${range === r ? 'bg-white shadow-sm' : 'text-slate-500'}`}>{r}</button>
            ))}
          </div>
        </div>
        {chart.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-400">No checks in this range yet</div>
        ) : (
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart} margin={{ left: -10, right: 8, top: 5 }}>
                <defs>
                  <linearGradient id="rt" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#0f766e" stopOpacity={0.3} />
                    <stop offset="100%" stopColor="#0f766e" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={fmtTime} tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis unit="ms" tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip
                  labelFormatter={(t) => new Date(Number(t)).toLocaleString()}
                  formatter={(v) => (v === null || v === undefined ? ['down', 'Response'] : [`${v} ms`, 'Response'])}
                />
                <Area type="linear" dataKey="ms" dot={chart.length < 60 ? { r: 2, fill: '#0f766e' } : false} stroke="#0f766e" strokeWidth={2} fill="url(#rt)" connectNulls={false} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <div className="border-b border-slate-100 px-4 py-3 font-semibold">Incidents</div>
          {!m.incidents?.length ? (
            <div className="px-4 py-8 text-center text-sm text-slate-400">No incidents 🎉</div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {m.incidents.map((i) => (
                <li key={i.id} className="px-4 py-3 text-sm">
                  <div className="flex items-center justify-between">
                    <span className={`font-medium ${i.resolved_at ? 'text-slate-700' : 'text-red-600'}`}>{i.resolved_at ? 'Resolved' : 'Ongoing'}</span>
                    <span className="text-xs text-slate-500">{duration(i.duration_sec)}</span>
                  </div>
                  <div className="text-slate-600">{i.cause}</div>
                  <div className="text-xs text-slate-400">{new Date(i.started_at).toLocaleString()}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <div className="border-b border-slate-100 px-4 py-3 font-semibold">Recent checks</div>
          <div className="max-h-96 overflow-y-auto">
            <table className="w-full text-sm">
              <tbody className="divide-y divide-slate-100">
                {[...results].reverse().slice(0, 50).map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2 text-xs text-slate-500">{new Date(r.checked_at).toLocaleTimeString()}</td>
                    <td className="py-2"><StatusBadge status={r.status} /></td>
                    <td className="py-2 text-xs">{r.http_code ?? ''}</td>
                    <td className="py-2 text-xs">{ms(r.response_ms)}</td>
                    <td className="max-w-[180px] truncate py-2 pr-4 text-xs text-slate-500" title={r.error_message ?? ''}>{r.error_message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!results.length && <div className="px-4 py-8 text-center text-sm text-slate-400">No checks yet</div>}
          </div>
        </Card>
      </div>
    </div>
  )
}

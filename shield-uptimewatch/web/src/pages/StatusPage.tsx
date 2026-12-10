import { api } from '../api/client'
import type { PublicStatus } from '../api/types'
import { ShieldLogo, Spinner, StatusDot } from '../components/ui'
import { usePoll } from '../hooks/usePoll'
import { duration, pct, STATUS_STYLE } from '../lib'

const OVERALL = {
  operational: { text: 'All systems operational', cls: 'bg-emerald-600' },
  degraded: { text: 'Some systems are degraded', cls: 'bg-amber-500' },
  major_outage: { text: 'Some systems are down', cls: 'bg-red-600' },
}
const DAYS = 90

function dayList(): string[] {
  const out: string[] = []
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 864e5)
    out.push(d.toISOString().slice(0, 10))
  }
  return out
}

export default function StatusPage() {
  const { data, error, loading } = usePoll(() => api<PublicStatus>('/api/public/status'), 30000)
  const days = dayList()

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-3xl px-4 py-10">
        <div className="mb-8 flex items-center gap-3">
          <ShieldLogo className="h-9 w-9" />
          <h1 className="text-2xl font-semibold">{data?.title ?? 'System Status'}</h1>
        </div>

        {loading && !data ? <div className="flex justify-center py-16"><Spinner /></div>
          : error && !data ? <div className="rounded-xl bg-white p-6 text-center text-slate-500 shadow-sm">Status is temporarily unavailable. Please try again shortly.</div>
          : data && (
            <>
              <div className={`rounded-xl px-6 py-5 text-lg font-semibold text-white shadow-sm ${OVERALL[data.overall].cls}`}>
                {OVERALL[data.overall].text}
              </div>

              <div className="mt-6 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-sm">
                {data.services.length === 0 && <div className="p-6 text-center text-sm text-slate-400">No public services yet.</div>}
                {data.services.map((s) => {
                  const byDay = new Map(s.days.map((d) => [d.day, d]))
                  return (
                    <div key={s.id} className="p-5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2.5 font-medium">
                          <StatusDot status={s.status} size="h-2.5 w-2.5" />{s.name}
                        </div>
                        <span className={`text-sm font-medium ${STATUS_STYLE[s.status]?.text}`}>{STATUS_STYLE[s.status]?.label}</span>
                      </div>
                      <div className="mt-3 flex h-8 gap-[2px]">
                        {days.map((day) => {
                          const d = byDay.get(day)
                          const ratio = d ? (d.total - d.down) / d.total : null
                          const color = ratio === null ? 'bg-slate-200' : ratio >= 0.99 ? 'bg-emerald-500' : ratio >= 0.95 ? 'bg-amber-400' : 'bg-red-500'
                          return (
                            <div key={day} className={`flex-1 rounded-[2px] ${color}`}
                              title={`${day}: ${ratio === null ? 'no data' : `${(ratio * 100).toFixed(2)}% uptime`}`} />
                          )
                        })}
                      </div>
                      <div className="mt-1.5 flex justify-between text-xs text-slate-400">
                        <span>{DAYS} days ago</span>
                        <span>{pct(s.uptime_90d)} uptime</span>
                        <span>Today</span>
                      </div>
                    </div>
                  )
                })}
              </div>

              <h2 className="mb-3 mt-10 text-lg font-semibold">Recent incidents</h2>
              <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
                {data.incidents.length === 0 ? (
                  <div className="p-6 text-center text-sm text-slate-400">No incidents reported.</div>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {data.incidents.map((i) => (
                      <li key={i.id} className="px-5 py-4 text-sm">
                        <div className="flex items-center justify-between">
                          <span className="font-medium">{i.service} — {i.resolved_at ? 'service disruption (resolved)' : 'service disruption (investigating)'}</span>
                          <span className={i.resolved_at ? 'text-emerald-600' : 'text-red-600'}>{i.resolved_at ? 'Resolved' : 'Ongoing'}</span>
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">{new Date(i.started_at).toLocaleString()} · lasted {duration(i.duration_sec)}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <p className="mt-8 text-center text-xs text-slate-400">
                Last updated {new Date(data.updated_at).toLocaleTimeString()} · Powered by Shield UptimeWatch
              </p>
            </>
          )}
      </div>
    </div>
  )
}

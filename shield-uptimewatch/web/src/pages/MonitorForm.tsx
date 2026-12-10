import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, ApiError } from '../api/client'
import type { Monitor, MonitorType } from '../api/types'
import { Button, Card, ErrorBox, Spinner } from '../components/ui'

type Form = {
  name: string; type: MonitorType; target: string; port: string; interval_sec: string; timeout_ms: string
  expected_status: string; keyword: string; slow_threshold_ms: string; ssl_warn_days: string; alert_email: string
  failure_threshold: string; is_public: boolean
}

const DEFAULTS: Form = {
  name: '', type: 'http', target: '', port: '', interval_sec: '60', timeout_ms: '10000', expected_status: '200-399',
  keyword: '', slow_threshold_ms: '2000', ssl_warn_days: '30', alert_email: '', failure_threshold: '2', is_public: true,
}

const TYPES: { value: MonitorType; title: string; desc: string }[] = [
  { value: 'http', title: 'HTTP(S)', desc: 'Website / API status code, response time, keyword' },
  { value: 'tcp', title: 'TCP / Ping', desc: 'Is the server reachable on a port?' },
  { value: 'ssl', title: 'SSL Certificate', desc: 'Days until the certificate expires' },
]

const PLACEHOLDER: Record<MonitorType, string> = { http: 'https://example.com', tcp: 'server.example.com', ssl: 'example.com' }
const INTERVALS = [['30', '30 seconds'], ['60', '1 minute'], ['300', '5 minutes'], ['900', '15 minutes'], ['3600', '1 hour'], ['21600', '6 hours'], ['43200', '12 hours']]

const input = 'mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20'

export default function MonitorForm() {
  const { id } = useParams()
  const editing = Boolean(id)
  const navigate = useNavigate()
  const [f, setF] = useState<Form>(DEFAULTS)
  const [loading, setLoading] = useState(editing)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!id) return
    api<Monitor>(`/api/monitors/${id}`)
      .then((m) => setF({
        name: m.name, type: m.type, target: m.target, port: m.port ? String(m.port) : '', interval_sec: String(m.interval_sec),
        timeout_ms: String(m.timeout_ms), expected_status: m.expected_status, keyword: m.keyword ?? '',
        slow_threshold_ms: String(m.slow_threshold_ms), ssl_warn_days: String(m.ssl_warn_days),
        alert_email: m.alert_email ?? '', failure_threshold: String(m.failure_threshold), is_public: m.is_public,
      }))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }, [id])

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }))

  function chooseType(t: MonitorType) {
    setF((p) => ({
      ...p, type: t,
      interval_sec: !editing ? (t === 'ssl' ? '21600' : '60') : p.interval_sec,
      port: t === 'tcp' && !p.port ? '443' : p.port,
    }))
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null); setFieldErrors({})
    const body = {
      name: f.name, type: f.type, target: f.target.trim(),
      port: f.port ? Number(f.port) : null,
      interval_sec: Number(f.interval_sec), timeout_ms: Number(f.timeout_ms),
      expected_status: f.expected_status, keyword: f.type === 'http' ? f.keyword || null : null,
      slow_threshold_ms: Number(f.slow_threshold_ms), ssl_warn_days: Number(f.ssl_warn_days),
      failure_threshold: Number(f.failure_threshold), is_public: f.is_public, alert_email: f.alert_email.trim() || null,
    }
    try {
      const m = await api<Monitor>(editing ? `/api/monitors/${id}` : '/api/monitors', { method: editing ? 'PUT' : 'POST', body })
      navigate(`/monitors/${m.id}`)
    } catch (err) {
      const ae = err as ApiError
      setError(ae.message)
      if (ae.details) setFieldErrors(Object.fromEntries(ae.details.map((d) => [d.field, d.message])))
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <div className="flex justify-center py-12"><Spinner /></div>
  const fe = (k: string) => fieldErrors[k] && <p className="mt-1 text-xs text-red-600">{fieldErrors[k]}</p>

  return (
    <form onSubmit={submit} className="mx-auto max-w-2xl space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">{editing ? 'Edit monitor' : 'Add monitor'}</h1>
        <p className="text-sm text-slate-500">Choose what to check and how often.</p>
      </div>
      <ErrorBox message={error} />

      <Card className="space-y-5 p-5">
        <div>
          <span className="text-sm font-medium text-slate-700">Monitor type</span>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {TYPES.map((t) => (
              <button type="button" key={t.value} onClick={() => chooseType(t.value)}
                className={`rounded-lg border p-3 text-left transition ${f.type === t.value ? 'border-teal-600 bg-teal-50 ring-2 ring-teal-600/20' : 'border-slate-200 hover:border-slate-300'}`}>
                <div className="text-sm font-semibold">{t.title}</div>
                <div className="mt-0.5 text-xs text-slate-500">{t.desc}</div>
              </button>
            ))}
          </div>
        </div>

        <label className="block">
          <span className="text-sm font-medium text-slate-700">Name</span>
          <input className={input} required maxLength={100} value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="My website" />
          {fe('name')}
        </label>

        <label className="block">
          <span className="text-sm font-medium text-slate-700">Alert email <span className="text-slate-400">(optional)</span></span>
          <input className={input} type="email" maxLength={200} value={f.alert_email} onChange={(e) => set('alert_email', e.target.value)} placeholder="you@example.com" />
          <p className="mt-1 text-xs text-slate-500">This address receives alerts for this monitor only. Leave blank to use shared alert channels.</p>
          {fe('alert_email')}
        </label>

        <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
          <label className="block">
            <span className="text-sm font-medium text-slate-700">{f.type === 'http' ? 'URL' : 'Hostname or IP'}</span>
            <input className={input} required value={f.target} onChange={(e) => set('target', e.target.value)} placeholder={PLACEHOLDER[f.type]} />
            {fe('target')}
          </label>
          {f.type !== 'http' && (
            <label className="block">
              <span className="text-sm font-medium text-slate-700">Port</span>
              <input className={input} type="number" min={1} max={65535} value={f.port} onChange={(e) => set('port', e.target.value)}
                placeholder={f.type === 'ssl' ? '443' : ''} required={f.type === 'tcp'} />
              {fe('port')}
            </label>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Check every</span>
            <select className={input} value={f.interval_sec} onChange={(e) => set('interval_sec', e.target.value)}>
              {INTERVALS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              {!INTERVALS.some(([v]) => v === f.interval_sec) && <option value={f.interval_sec}>{f.interval_sec} seconds</option>}
            </select>
            {fe('interval_sec')}
          </label>
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Alert after</span>
            <select className={input} value={f.failure_threshold} onChange={(e) => set('failure_threshold', e.target.value)}>
              {[1, 2, 3, 5].map((n) => <option key={n} value={n}>{n} failed check{n > 1 ? 's' : ''} in a row</option>)}
            </select>
          </label>
        </div>
      </Card>

      <Card className="space-y-4 p-5">
        <div className="text-sm font-semibold text-slate-800">Advanced</div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Timeout (ms)</span>
            <input className={input} type="number" min={1000} max={30000} step={500} value={f.timeout_ms} onChange={(e) => set('timeout_ms', e.target.value)} />
            {fe('timeout_ms')}
          </label>
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Slow if slower than (ms)</span>
            <input className={input} type="number" min={100} max={60000} value={f.slow_threshold_ms} onChange={(e) => set('slow_threshold_ms', e.target.value)} />
          </label>
          {f.type === 'http' && (
            <>
              <label className="block">
                <span className="text-sm font-medium text-slate-700">Expected status codes</span>
                <input className={input} value={f.expected_status} onChange={(e) => set('expected_status', e.target.value)} placeholder="200-399" />
                {fe('expected_status')}
              </label>
              <label className="block">
                <span className="text-sm font-medium text-slate-700">Must contain keyword <span className="text-slate-400">(optional)</span></span>
                <input className={input} maxLength={200} value={f.keyword} onChange={(e) => set('keyword', e.target.value)} />
              </label>
            </>
          )}
          {f.type === 'ssl' && (
            <label className="block">
              <span className="text-sm font-medium text-slate-700">Warn when SSL expires within (days)</span>
              <input className={input} type="number" min={1} max={365} value={f.ssl_warn_days} onChange={(e) => set('ssl_warn_days', e.target.value)} />
            </label>
          )}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={f.is_public} onChange={(e) => set('is_public', e.target.checked)} className="h-4 w-4 accent-teal-700" />
          Show on public status page <span className="text-slate-400">(name and status only, never the URL)</span>
        </label>
      </Card>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={() => navigate(-1)}>Cancel</Button>
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Create monitor'}</Button>
      </div>
    </form>
  )
}

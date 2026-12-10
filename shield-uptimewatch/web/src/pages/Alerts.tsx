import { useState } from 'react'
import { api, ApiError } from '../api/client'
import type { AlertChannel, AlertLogEntry } from '../api/types'
import { Button, Card, ErrorBox } from '../components/ui'
import { usePoll } from '../hooks/usePoll'

const EVENT_LABEL: Record<string, string> = {
  down: '🔴 Down', recovery: '🟢 Recovered', ssl_expiring: '⚠️ SSL expiring', ssl_expired: '🔴 SSL expired', test: '✅ Test',
}
const input = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20'

export default function Alerts() {
  const ch = usePoll(() => api<{ channels: AlertChannel[]; providers: { email: boolean; sms: boolean } }>('/api/alerts/channels'), 30000)
  const log = usePoll(() => api<AlertLogEntry[]>('/api/alerts/log'), 10000)
  const [type, setType] = useState<'email' | 'sms'>('email')
  const [dest, setDest] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState<number | 'add' | null>(null)

  async function add(e: React.FormEvent) {
    e.preventDefault()
    setBusy('add'); setMsg(null)
    try {
      await api('/api/alerts/channels', { method: 'POST', body: { type, destination: dest.trim() } })
      setDest('')
      await ch.reload()
    } catch (err) {
      const ae = err as ApiError
      setMsg({ ok: false, text: ae.details?.[0]?.message ?? ae.message })
    } finally { setBusy(null) }
  }

  async function run(id: number, path: string, method: string, body?: unknown, success?: string) {
    setBusy(id); setMsg(null)
    try {
      await api(path, { method, body })
      if (success) setMsg({ ok: true, text: success })
      await Promise.all([ch.reload(), log.reload()])
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message })
      await log.reload()
    } finally { setBusy(null) }
  }

  const providers = ch.data?.providers
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Alerts</h1>
        <p className="text-sm text-slate-500">Automatic alerts go to the email configured on each monitor. Shared channels below are used as fallback when a monitor has no alert email.</p>
      </div>

      {providers && !providers.email && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Email sending is not configured on the server yet. Set <code>SMTP_USER</code>, <code>SMTP_PASS</code> and <code>ALERT_FROM_EMAIL</code> for your SMTP provider in the backend environment.
        </div>
      )}
      <ErrorBox message={ch.error} />
      {msg && (
        <div className={`rounded-lg border px-4 py-3 text-sm ${msg.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-red-200 bg-red-50 text-red-700'}`}>{msg.text}</div>
      )}

      <Card className="p-5">
        <div className="mb-3 font-semibold">Add a channel</div>
        <form onSubmit={add} className="flex flex-col gap-2 sm:flex-row">
          <select className={`${input} sm:w-44`} value={type} onChange={(e) => setType(e.target.value as 'email' | 'sms')}>
            <option value="email">Email</option>
            <option value="sms">SMS (coming soon)</option>
          </select>
          <input className={input} required value={dest} onChange={(e) => setDest(e.target.value)}
            placeholder={type === 'email' ? 'ops@yourcompany.com' : '+923001234567'} type={type === 'email' ? 'email' : 'tel'} />
          <Button type="submit" disabled={busy === 'add'}>Add</Button>
        </form>
        {type === 'sms' && (
          <p className="mt-2 text-xs text-slate-500">SMS numbers can be saved now; sending will start once an SMS provider is connected.</p>
        )}
      </Card>

      <Card>
        <div className="border-b border-slate-100 px-4 py-3 font-semibold">Channels</div>
        {!ch.data?.channels.length ? (
          <div className="px-4 py-8 text-center text-sm text-slate-400">No channels yet. Add an email above to receive alerts.</div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {ch.data.channels.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div className="flex items-center gap-3">
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium uppercase text-slate-600">{c.type}</span>
                  <span className={`text-sm ${c.enabled ? '' : 'text-slate-400 line-through'}`}>{c.destination}</span>
                  {c.type === 'sms' && !providers?.sms && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-700">coming soon</span>}
                </div>
                <div className="flex gap-1">
                  <Button variant="ghost" disabled={busy === c.id || (c.type === 'sms' && !providers?.sms)}
                    onClick={() => run(c.id, `/api/alerts/channels/${c.id}/test`, 'POST', undefined, `Test alert sent to ${c.destination}`)}>
                    Send test
                  </Button>
                  <Button variant="ghost" disabled={busy === c.id} onClick={() => run(c.id, `/api/alerts/channels/${c.id}`, 'PATCH', { enabled: !c.enabled })}>
                    {c.enabled ? 'Disable' : 'Enable'}
                  </Button>
                  <Button variant="ghost" className="text-red-600" disabled={busy === c.id}
                    onClick={() => confirm('Remove this channel?') && run(c.id, `/api/alerts/channels/${c.id}`, 'DELETE')}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <div className="border-b border-slate-100 px-4 py-3 font-semibold">Alert history</div>
        {!log.data?.length ? (
          <div className="px-4 py-8 text-center text-sm text-slate-400">No alerts sent yet</div>
        ) : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-sm">
              <tbody className="divide-y divide-slate-100">
                {log.data.map((l) => (
                  <tr key={l.id}>
                    <td className="whitespace-nowrap px-4 py-2 text-xs text-slate-500">{new Date(l.sent_at).toLocaleString()}</td>
                    <td className="whitespace-nowrap py-2 text-xs">{EVENT_LABEL[l.event] ?? l.event}</td>
                    <td className="py-2 text-xs text-slate-600">{l.destination}</td>
                    <td className="py-2 pr-4 text-xs">
                      {l.success ? <span className="text-emerald-600">Delivered</span> : <span className="text-red-600" title={l.error ?? ''}>Failed: {l.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}

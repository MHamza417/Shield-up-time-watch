import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, auth } from '../api/client'
import { Button, ErrorBox, ShieldLogo } from '../components/ui'

export default function Login() {
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const r = await api<{ token: string }>('/api/auth/login', { method: 'POST', body: { email, password } })
      auth.set(r.token)
      navigate('/')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-900 via-slate-800 to-teal-900 px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl bg-white p-8 shadow-2xl">
        <div className="mb-6 flex flex-col items-center text-center">
          <ShieldLogo className="h-12 w-12" />
          <h1 className="mt-3 text-xl font-semibold">Shield UptimeWatch</h1>
          <p className="text-sm text-slate-500">Sign in to the monitoring dashboard</p>
        </div>
        <div className="space-y-4">
          <ErrorBox message={error} />
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Email</span>
            <input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20" />
          </label>
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Password</span>
            <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20" />
          </label>
          <Button type="submit" disabled={busy} className="w-full">{busy ? 'Signing in…' : 'Sign in'}</Button>
        </div>
        <a href="/status" className="mt-6 block text-center text-sm text-slate-500 hover:text-teal-700">View public status page →</a>
      </form>
    </div>
  )
}

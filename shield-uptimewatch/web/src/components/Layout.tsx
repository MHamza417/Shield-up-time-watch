import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { auth } from '../api/client'
import { ShieldLogo } from './ui'

const NAV = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/monitors/new', label: 'Add Monitor' },
  { to: '/incidents', label: 'Incidents' },
  { to: '/alerts', label: 'Alerts' },
]

export function Layout() {
  const navigate = useNavigate()
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-3">
          <NavLink to="/" className="flex items-center gap-2 font-semibold text-slate-900">
            <ShieldLogo />
            <span className="hidden sm:inline">Shield <span className="text-teal-700">UptimeWatch</span></span>
          </NavLink>
          <nav className="flex flex-1 gap-1 overflow-x-auto">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                className={({ isActive }) =>
                  `whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium ${isActive ? 'bg-teal-50 text-teal-800' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <a href="/status" target="_blank" rel="noreferrer" className="hidden text-sm text-slate-500 hover:text-teal-700 md:inline">
            Status page ↗
          </a>
          <button
            onClick={() => { auth.clear(); navigate('/login') }}
            className="rounded-lg px-3 py-1.5 text-sm text-slate-500 hover:bg-slate-100"
          >
            Log out
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  )
}

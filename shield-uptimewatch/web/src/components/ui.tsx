import type { ReactNode } from 'react'
import type { Status } from '../api/types'
import { STATUS_STYLE } from '../lib'

export function StatusBadge({ status }: { status: Status }) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.unknown
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${s.badge}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot} ${status === 'down' ? 'animate-pulse' : ''}`} />
      {s.label}
    </span>
  )
}

export function StatusDot({ status, size = 'h-3 w-3' }: { status: Status; size?: string }) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.unknown
  return (
    <span className={`relative inline-flex ${size}`}>
      {(status === 'up' || status === 'down') && (
        <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-40 ${s.dot}`} />
      )}
      <span className={`relative inline-flex rounded-full ${size} ${s.dot}`} />
    </span>
  )
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-slate-200 bg-white shadow-sm ${className}`}>{children}</div>
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: string }) {
  return (
    <Card className="p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tone ?? 'text-slate-900'}`}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-slate-400">{hint}</div>}
    </Card>
  )
}

type BtnVariant = 'primary' | 'secondary' | 'danger' | 'ghost'
const BTN: Record<BtnVariant, string> = {
  primary: 'bg-teal-700 text-white hover:bg-teal-800 shadow-sm',
  secondary: 'bg-white text-slate-700 ring-1 ring-inset ring-slate-300 hover:bg-slate-50 shadow-sm',
  danger: 'bg-white text-red-600 ring-1 ring-inset ring-red-200 hover:bg-red-50',
  ghost: 'text-slate-600 hover:bg-slate-100',
}

export function Button({ variant = 'primary', className = '', ...props }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant }) {
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${BTN[variant]} ${className}`}
    />
  )
}

export function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null
  return <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{message}</div>
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Card className="flex flex-col items-center px-6 py-14 text-center">
      <div className="text-base font-semibold text-slate-800">{title}</div>
      <div className="mt-1 max-w-md text-sm text-slate-500">{children}</div>
    </Card>
  )
}

export function Spinner() {
  return <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-teal-700" />
}

export function ShieldLogo({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <path d="M16 2 4 6.5v8.2C4 22.3 9.2 28.6 16 30c6.8-1.4 12-7.7 12-15.3V6.5L16 2Z" fill="#0f766e" />
      <path d="m10 16.5 4 4 8-9" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

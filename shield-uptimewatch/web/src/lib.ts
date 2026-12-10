import type { Status } from './api/types'

export const STATUS_STYLE: Record<Status, { label: string; dot: string; badge: string; text: string }> = {
  up: { label: 'Up', dot: 'bg-emerald-500', badge: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20', text: 'text-emerald-600' },
  down: { label: 'Down', dot: 'bg-red-500', badge: 'bg-red-50 text-red-700 ring-red-600/20', text: 'text-red-600' },
  degraded: { label: 'Degraded', dot: 'bg-amber-500', badge: 'bg-amber-50 text-amber-700 ring-amber-600/20', text: 'text-amber-600' },
  pending: { label: 'Pending', dot: 'bg-slate-400', badge: 'bg-slate-100 text-slate-600 ring-slate-500/20', text: 'text-slate-500' },
  paused: { label: 'Paused', dot: 'bg-slate-300', badge: 'bg-slate-100 text-slate-500 ring-slate-500/20', text: 'text-slate-400' },
  unknown: { label: 'No data', dot: 'bg-slate-300', badge: 'bg-slate-100 text-slate-500 ring-slate-500/20', text: 'text-slate-400' },
}

export function timeAgo(iso: string | null): string {
  if (!iso) return 'never'
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 5) return 'just now'
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export function duration(sec: number): string {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`, !d && !h && `${s}s`].filter(Boolean).join(' ')
}

export const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v.toFixed(v === 100 ? 0 : 2)}%`)
export const ms = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v} ms`)

export function intervalLabel(sec: number): string {
  if (sec < 60) return `${sec}s`
  if (sec < 3600) return `${Math.round(sec / 60)}m`
  return `${Math.round(sec / 3600)}h`
}

export const TYPE_LABEL = { http: 'HTTP(S)', tcp: 'TCP / Ping', ssl: 'SSL Certificate' } as const

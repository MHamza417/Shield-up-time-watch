import type { RecentPoint } from '../api/types'

/** Tiny response-time bars, coloured by result. */
export function Sparkline({ points, count = 30 }: { points: RecentPoint[]; count?: number }) {
  const data = points.slice(-count)
  const max = Math.max(1, ...data.map((p) => p.ms ?? 0))
  const pad = Array.from({ length: Math.max(0, count - data.length) })
  return (
    <div className="flex h-8 items-end gap-[2px]" aria-label="Recent checks">
      {pad.map((_, i) => <div key={`p${i}`} className="h-1 flex-1 rounded-sm bg-slate-100" />)}
      {data.map((p, i) => (
        <div
          key={i}
          title={`${new Date(p.t).toLocaleTimeString()} — ${p.s}${p.ms !== null ? `, ${p.ms} ms` : ''}`}
          className={`flex-1 rounded-sm ${p.s === 'down' ? 'bg-red-400' : p.s === 'degraded' ? 'bg-amber-400' : 'bg-emerald-400'}`}
          style={{ height: p.s === 'down' ? '100%' : `${Math.max(12, ((p.ms ?? 0) / max) * 100)}%` }}
        />
      ))}
    </div>
  )
}

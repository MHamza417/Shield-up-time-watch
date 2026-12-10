import { Link } from 'react-router-dom'
import { api } from '../api/client'
import type { Incident } from '../api/types'
import { Card, Empty, ErrorBox, Spinner } from '../components/ui'
import { usePoll } from '../hooks/usePoll'
import { duration } from '../lib'

export default function Incidents() {
  const { data, error, loading } = usePoll(() => api<Incident[]>('/api/incidents'), 10000)
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Incidents</h1>
        <p className="text-sm text-slate-500">Every confirmed outage, from first failure to recovery.</p>
      </div>
      <ErrorBox message={error} />
      {loading && !data ? <div className="flex justify-center py-12"><Spinner /></div>
        : !data?.length ? <Empty title="No incidents yet">When a monitor goes down, the outage will be recorded here.</Empty>
        : (
          <Card className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="px-4 py-3">Status</th><th className="px-4 py-3">Monitor</th><th className="px-4 py-3">Cause</th><th className="px-4 py-3">Started</th><th className="px-4 py-3">Duration</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.map((i) => (
                  <tr key={i.id}>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${i.resolved_at ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
                        {i.resolved_at ? 'Resolved' : 'Ongoing'}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-medium"><Link className="hover:text-teal-700" to={`/monitors/${i.monitor_id}`}>{i.monitor_name}</Link></td>
                    <td className="px-4 py-3 text-slate-600">{i.cause}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-500">{new Date(i.started_at).toLocaleString()}</td>
                    <td className="whitespace-nowrap px-4 py-3">{duration(i.duration_sec)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
    </div>
  )
}

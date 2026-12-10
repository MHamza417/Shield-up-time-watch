import { lazy, Suspense, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { auth } from './api/client'
import { Layout } from './components/Layout'
import Alerts from './pages/Alerts'
import Dashboard from './pages/Dashboard'
import Incidents from './pages/Incidents'
import Login from './pages/Login'
import MonitorForm from './pages/MonitorForm'
import StatusPage from './pages/StatusPage'

// Charts (recharts) are only needed on the detail page, so load that page on demand.
const MonitorDetail = lazy(() => import('./pages/MonitorDetail'))

function Protected({ children }: { children: ReactNode }) {
  return auth.token ? children : <Navigate to="/login" replace />
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/status" element={<StatusPage />} />
        <Route element={<Protected><Layout /></Protected>}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/monitors/new" element={<MonitorForm />} />
          <Route path="/monitors/:id" element={<Suspense fallback={null}><MonitorDetail /></Suspense>} />
          <Route path="/monitors/:id/edit" element={<MonitorForm />} />
          <Route path="/incidents" element={<Incidents />} />
          <Route path="/alerts" element={<Alerts />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}

const API_URL = (import.meta.env.VITE_API_URL ?? 'https://shield-up-time-watch.onrender.com').replace(/\/$/, '')
const TOKEN_KEY = 'uw_token'

export const auth = {
  get token() { return localStorage.getItem(TOKEN_KEY) },
  set(token: string) { localStorage.setItem(TOKEN_KEY, token) },
  clear() { localStorage.removeItem(TOKEN_KEY) },
}

export class ApiError extends Error {
  status: number
  details?: { field: string; message: string }[]
  constructor(status: number, message: string, details?: { field: string; message: string }[]) {
    super(message)
    this.status = status
    this.details = details
  }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {}
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`

  let res: Response
  try {
    res = await fetch(API_URL + path, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    })
  } catch {
    throw new ApiError(0, 'Cannot reach the server. It may be starting up — try again in a few seconds.')
  }

  if (res.status === 401 && path !== '/api/auth/login') {
    auth.clear()
    if (!location.pathname.startsWith('/login')) location.assign('/login')
  }
  if (res.status === 204) return undefined as T
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`, data.details)
  return data as T
}

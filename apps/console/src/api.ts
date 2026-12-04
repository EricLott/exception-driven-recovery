import type { Incident } from '../../../packages/sdk/src'

export interface Scenario {
  id: string
  name: string
  description?: string
  input?: unknown
  readOnly?: boolean
}
export interface Dashboard {
  incidents: Incident[]
  scenarios: Scenario[]
  activeSha: string
  slaMs: number
  workers?: { accepting: boolean; queued: number; running: number; limit: number; capacity: boolean; releaseReady: boolean }
  releaseMode?: 'local' | 'report-only' | 'validate-only'
  totalIncidents: number
  metrics: {states: Record<string,number>; recovered: number; recoveryDurationMsSum: number; withinSlaRecovered: number}
}
export class ServiceError extends Error {
  constructor(public status: number, public reference: string | null) { super('Local request failed') }
}
export async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw new ServiceError(response.status,response.headers.get('X-Request-Id'))
  return response.json() as Promise<T>
}

export function formatDuration(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return Math.round(ms) + ' ms'
  if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s'
  return Math.floor(ms / 60000) + 'm ' + Math.floor((ms % 60000) / 1000) + 's'
}

export function prettyTime(date: number) {
  return new Date(date).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export const finalStates = new Set(['Recovered', 'Escalated', 'Failed'])
export const getName = (scenarios: Scenario[], id: string) => scenarios.find(s => s.id === id)?.name ?? (id === 'browser' ? 'Browser exception' : id)

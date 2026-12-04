import { sessionOutcome, type Incident, type Operation } from './index'

export interface Session {
  operation: Operation
  deadline: number
  reference: string
  stage: string
  incidentId?: string
  terminal?: 'disabled' | 'unavailable' | 'expired' | 'terminal'
}

const activeKey = 'edr:active-session'
const replayKey = 'edr:replay-read-only'
export function loadSession(): Session | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(activeKey) ?? 'null')
    return typeof saved?.operation?.scenarioId === 'string' && Number.isFinite(saved.deadline) ? saved : null
  } catch { return null }
}
export function saveSession(session: Session | null) {
  if (session) sessionStorage.setItem(activeKey, JSON.stringify(session))
  else sessionStorage.removeItem(activeKey)
}
export function loadReplay(): Operation | null {
  const raw = sessionStorage.getItem(replayKey)
  sessionStorage.removeItem(replayKey)
  try {
    const value = JSON.parse(raw ?? 'null')
    return typeof value?.scenarioId === 'string' ? value : null
  } catch { return null }
}
export function observeIncident(session: Session, incident: Incident): Session {
  if (session.terminal || (session.incidentId && incident.id !== session.incidentId)) return session
  const outcome = sessionOutcome(incident)
  const updated = { ...session, incidentId: incident.id, reference: incident.id, deadline: incident.deadline, stage: incident.state }
  if (outcome === 'expired' || outcome === 'terminal') return { ...updated, terminal: outcome }
  if (outcome === 'reload') {
    // A hard navigation fetches the active release. Only replay a caller-designated, read-only action.
    if (session.operation.scenarioId !== 'browser') sessionStorage.setItem(replayKey, JSON.stringify(session.operation))
    saveSession(null)
    location.reload()
  }
  return updated
}

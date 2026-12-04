import { sessionOutcome, type Incident, type Operation } from './index'

export interface Session {
  operation: Operation
  deadline: number
  reference: string
  stage: string
  incidentId?: string
  terminal?: 'disabled' | 'unavailable' | 'expired' | 'terminal' | 'release'
}

export interface ReplayTicket {
  scenarioId: string
  incidentId: string
  sourceSha: string
  targetSha: string
}
const revision = /^[a-f0-9]{40}$/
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
export function loadReplay(): ReplayTicket | null {
  const raw = sessionStorage.getItem(replayKey)
  sessionStorage.removeItem(replayKey)
  try {
    const value = JSON.parse(raw ?? 'null')
    return typeof value?.scenarioId === 'string' && typeof value.incidentId === 'string' &&
      revision.test(value.sourceSha) && revision.test(value.targetSha) && value.sourceSha !== value.targetSha ? value : null
  } catch { return null }
}
export function observeIncident(session: Session, incident: Incident): Session {
  if (session.terminal || (session.incidentId && incident.id !== session.incidentId)) return session
  const outcome = sessionOutcome(incident)
  const updated = { ...session, incidentId: incident.id, reference: incident.id, deadline: incident.deadline, stage: incident.state }
  if (outcome === 'expired' || outcome === 'terminal') return { ...updated, terminal: outcome }
  if (outcome === 'reload') {
    const deployment = incident.result?.deployment
    if (session.operation.scenarioId !== incident.scenarioId || session.operation.sha !== incident.sha ||
        deployment?.ok !== true || deployment.rolledBack !== false || deployment.previousSha !== incident.sha ||
        !revision.test(deployment.activeSha) || deployment.activeSha === incident.sha) return { ...updated, terminal:'release' }
    if (session.operation.readOnly === true) {
      const ticket: ReplayTicket = { scenarioId: incident.scenarioId, incidentId: incident.id, sourceSha: incident.sha, targetSha: deployment.activeSha }
      sessionStorage.setItem(replayKey, JSON.stringify(ticket))
    }
    saveSession(null)
    location.reload()
  }
  return updated
}

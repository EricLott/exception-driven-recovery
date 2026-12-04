export interface Fault {
  name: string
  message: string
  stack: string
}

export interface Incident {
  id: string
  scenarioId: string
  fingerprint: string
  sha: string
  state: string
  userState: string
  createdAt: number
  deadline: number
  finishedAt?: number | null
  occurrences: number
  timeline: { at: number; state: string; message: string }[]
  phases: Record<string, number | null | undefined>
  result?: {
    confidence?: number | null
    risk?: string | null
    diff?: string
    rootCause?: string
    provider?: string
    model?: string | null
    repairSource?: string | null
    agentConfidence?: number | null
    agentRisk?: string
    reason?: string
    checks?: { name: string; passed: boolean; detail?: string }[]
    deployment?: { ok: boolean; previousSha?: string; activeSha: string; rolledBack: boolean }
    usage?: { inputTokens?: number | null; outputTokens?: number | null; estimatedCost?: number | null } | null
  }
  issue?: unknown
}

export interface Operation {
  scenarioId: string
  sha: string
  readOnly?: boolean
}

export class ApplicationFault extends Error {
  constructor(fault: Fault, public operation: Operation) {
    super(fault.message)
    this.name = fault.name
    this.stack = fault.stack
  }
}

// Send only known diagnostic shapes. Exception text and frame URLs can contain client data.
export function sanitizeFault(value: unknown): Fault {
  const error = value instanceof Error ? value : new Error()
  const name = /^(TypeError|RangeError|SyntaxError|ReferenceError|Error|ContractError|AssertionError)$/.test(error.name)
    ? error.name : 'ApplicationError'
  const property = /Cannot read properties of (null|undefined)/.exec(String(error.message).slice(0,512))
  const message = property ? property[0] : 'Application operation failed'
  const frames = String(error.stack ?? '').slice(0,8192).split('\n').slice(1, 25).flatMap(line => {
    // Keep a compact source suffix. Drop usernames, full URLs, arguments and free-form frame text.
    const match = /(?:^|[\\/\s(])([\w.-]{1,64}\.(?:[cm]?[jt]sx?))(?:(?:\?[^\s):]{0,100})?):(\d{1,7}):(\d{1,7})\)?\s*$/.exec(line)
    if (!match) return []
    const symbol = /^\s*at\s+([A-Za-z_$][\w.$]{0,79})\s+\(/.exec(line)?.[1]
    return [symbol ? `    at ${symbol} (${match[1]}:${match[2]}:${match[3]})` : `    at ${match[1]}:${match[2]}:${match[3]}`]
  }).slice(0, 8)
  return { name, message, stack: [name, ...frames].join('\n') }
}

export async function fingerprint(fault: Fault, sha: string): Promise<string> {
  const canonical = [sha, fault.name, fault.message, ...fault.stack.split('\n').slice(1, 4)].join('\n')
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export interface IncidentReport extends Operation {
  error: Fault
  fingerprint: string
  context: { surface: 'business-app' | 'browser'; language: string; online: boolean }
}

export interface CaptureOptions {
  enabled(): boolean
  currentVersion(): string
  report(report: IncidentReport): Promise<Incident>
  onPending(operation: Operation): void
  onIncident(incident: Incident): void
  onTerminal(reason: 'disabled' | 'unavailable', operation: Operation): void
}

/** A host supplies its transport and presentation. Returns a cleanup function for global listeners. */
export function createRecoverySdk(options: CaptureOptions) {
  async function capture(cause: unknown) {
    const operation = cause instanceof ApplicationFault ? cause.operation : { scenarioId: 'browser', sha: options.currentVersion() }
    if (!options.enabled()) {
      options.onTerminal('disabled', operation)
      return
    }
    options.onPending(operation)
    try {
      const error = sanitizeFault(cause)
      const incident = await options.report({
        ...operation, error, fingerprint: await fingerprint(error, operation.sha),
        context: {
          surface: cause instanceof ApplicationFault ? 'business-app' : 'browser',
          language: /^[a-z]{2}(?:-[A-Z]{2})?$/.test(navigator.language) ? navigator.language : 'other',
          online: navigator.onLine,
        },
      })
      options.onIncident(incident)
    } catch {
      options.onTerminal('unavailable', operation)
    }
  }
  function install() {
    const onError = (event: ErrorEvent) => {
      if (!event.error) return
      event.preventDefault()
      void capture(event.error)
    }
    const onRejection = (event: PromiseRejectionEvent) => {
      event.preventDefault()
      void capture(event.reason)
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }
  return { capture, install }
}

export function sessionOutcome(incident: Incident, now = Date.now()) {
  const user = String(incident.userState).toLowerCase()
  if (user.includes('expire') || incident.state === 'SLA Expired') return 'expired'
  if (incident.state === 'Escalated' || incident.state === 'Failed') return 'terminal'
  if (incident.state === 'Recovered' && (incident.finishedAt ?? now) <= incident.deadline) return 'reload'
  return now >= incident.deadline ? 'expired' : 'waiting'
}

/** Reconnect automatically with EventSource; periodic refresh also covers missed events. */
export function subscribe(refresh: () => void, connection: (connected: boolean) => void) {
  const stream = new EventSource('/api/events')
  stream.onopen = () => { connection(true); refresh() }
  stream.onerror = () => connection(false)
  stream.addEventListener('update', refresh)
  const timer = window.setInterval(refresh, 3000)
  return () => { stream.close(); window.clearInterval(timer) }
}

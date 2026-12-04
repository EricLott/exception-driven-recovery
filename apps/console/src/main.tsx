import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, FluentProvider, makeStyles, tokens, webDarkTheme, webLightTheme } from '@fluentui/react-components'
import { Apps20Regular, Branch20Regular, ChevronRight16Regular, Grid20Regular, Pulse24Regular } from '@fluentui/react-icons'
import { createRecoverySdk, subscribe, type Incident, type Operation } from '../../../packages/sdk/src'
import { RecoveryBoundary } from '../../../packages/sdk/src/RecoveryBoundary'
import { loadReplay, loadSession, observeIncident, saveSession, type ReplayTicket, type Session } from '../../../packages/sdk/src/session'
import { formatDuration, request, ServiceError, type Dashboard } from './api'
import { BusinessApp, RecoveryCard, throwApplicationFault, type RunResult } from './BusinessApp'
import { Overview } from './Overview'
import './styles.css'

const useStyles = makeStyles({
  main: { backgroundColor: tokens.colorNeutralBackground2, color: tokens.colorNeutralForeground1, minHeight: '100vh' },
  brand: { display: 'grid', placeItems: 'center', width: '40px', height: '40px', borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorBrandBackground, color: tokens.colorNeutralForegroundOnBrand },
})
const empty: Dashboard = { incidents: [], scenarios: [], activeSha: '', slaMs: 120000, totalIncidents:0,
  metrics:{states:{},recovered:0,recoveryDurationMsSum:0,withinSlaRecovered:0} }
const route = () => location.hash === '#application' ? 'application' : 'overview'
const to = (view: string) => { location.hash = view === 'application' ? 'application' : 'overview' }
function pending(operation: Operation, slaMs: number): Session {
  return { operation, deadline: Date.now() + slaMs, reference: 'LOCAL-' + crypto.randomUUID().slice(0,8), stage: 'Opening incident' }
}

function Console() {
  const styles = useStyles()
  const [data,setData] = useState(empty)
  const [view,setView] = useState(route)
  const [connected,setConnected] = useState(false)
  const [loading,setLoading] = useState(true)
  const [systemError,setSystemError] = useState('')
  const [enabled,setEnabledState] = useState(() => localStorage.getItem('edr:enabled') !== 'false')
  const [session,setSession] = useState(loadSession)
  const sessionRef = useRef(session)
  const [replay] = useState(loadReplay)
  const [selected,setSelected] = useState(replay?.scenarioId ?? session?.operation.scenarioId ?? '')
  const [result,setResult] = useState<Extract<RunResult,{ok:true}>|null>(null)
  const [busy,setBusy] = useState(false)
  const [replayed,setReplayed] = useState(false)
  const [serviceError,setServiceError] = useState('')
  const [boundaryKey,setBoundaryKey] = useState(0)
  const context = useRef({ data, enabled })
  context.current = { data, enabled }
  const fetchId = useRef(0)
  const setLocalSession = useCallback((next: Session|null) => {
    saveSession(next); sessionRef.current = next; setSession(next)
  },[])
  const onIncident = useCallback((incident: Incident) => {
    const current = sessionRef.current
    if (!current || current.operation.scenarioId !== incident.scenarioId || (current.incidentId && current.incidentId !== incident.id)) return
    if (current.terminal && !current.incidentId) {
      setLocalSession({ ...current, incidentId:incident.id, reference:incident.id })
      return
    }
    const next = observeIncident(current,incident)
    // observeIncident starts a hard reload after removing the pending record.
    if (next.stage !== 'Recovered' || next.terminal) setLocalSession(next)
  },[setLocalSession])
  const refresh = useCallback(async () => {
    const sequence = ++fetchId.current
    try {
      const fresh = await request<Dashboard>('/api/dashboard')
      if (sequence !== fetchId.current) return
      setData(fresh); setLoading(false); setSystemError('')
      const current = sessionRef.current
      if (current?.incidentId && !current.terminal) {
        const incident = fresh.incidents.find(i => i.id === current.incidentId)
        onIncident(incident ?? (await request<{incident:Incident}>('/api/incidents/' + encodeURIComponent(current.incidentId))).incident)
      }
    } catch {
      if (sequence === fetchId.current) { setLoading(false); setSystemError('The local service is unavailable. Reconnecting…') }
    }
  },[onIncident])
  const [sdk] = useState(() => createRecoverySdk({
    enabled: () => context.current.enabled,
    currentVersion: () => context.current.data.activeSha,
    report: body => request<{ incident: Incident }>('/api/incidents',body).then(r=>r.incident),
    onPending: operation => {
      to('application')
      const active = sessionRef.current
      if (!active) setLocalSession(pending(operation,context.current.data.slaMs))
    },
    onIncident,
    onTerminal: (reason,operation) => {
      to('application')
      const active = sessionRef.current ?? pending(operation,context.current.data.slaMs)
      if (!active.terminal) setLocalSession({ ...active, terminal:reason })
    },
  }))
  useEffect(() => {
    const handleHash = () => setView(route())
    window.addEventListener('hashchange',handleHash)
    const stopCapture = sdk.install()
    const stopEvents = subscribe(()=>void refresh(),setConnected)
    void refresh()
    if (sessionRef.current || replay) to('application')
    return () => { window.removeEventListener('hashchange',handleHash); stopCapture(); stopEvents() }
  },[sdk,refresh,replay])
  useEffect(() => {
    if (!session || session.terminal) return
    const timer = window.setTimeout(() => {
      const current = sessionRef.current
      if (current && !current.terminal) setLocalSession({ ...current, terminal:'expired' })
    },Math.max(0,session.deadline-Date.now()))
    return () => clearTimeout(timer)
  },[session,setLocalSession])

  const execute = useCallback(async (id: string, ticket?: ReplayTicket) => {
    if (!id) return
    setBusy(true); setReplayed(!!ticket); setResult(null); setServiceError('')
    let responses: RunResult[]
    try {
      const operation = () => request<RunResult>('/api/run',{scenarioId:id,replay:ticket})
      responses = id === 'concurrent' && !ticket ? await Promise.all([operation(),operation()]) : [await operation()]
    } catch (error) {
      setBusy(false)
      if (ticket && error instanceof ServiceError && error.status === 409)
        setServiceError('Automatic replay stopped. The service could not confirm the corrected release for incident ' + ticket.incidentId + '.')
      else setServiceError('The local service could not run the operation. Try again when the service reconnects.')
      return
    }
    setBusy(false)
    for (const response of responses) {
      if (ticket && response.sha !== ticket.targetSha) setServiceError('The release changed during replay. Check incident ' + ticket.incidentId + '.')
      else if (response.ok) setResult(response)
      else if (ticket) setServiceError('The operation still failed on the promoted release. Check incident ' + ticket.incidentId + '.')
      // Surface the business exception to the global SDK, as an unhandled application rejection.
      else void Promise.resolve().then(() => throwApplicationFault(response,id,context.current.data.scenarios.find(s=>s.id===id)?.readOnly === true))
    }
  },[])
  const startedReplay = useRef(false)
  useEffect(() => {
    if (replay && data.scenarios.length && !startedReplay.current) {
      startedReplay.current = true
      void execute(replay.scenarioId,replay)
    }
  },[data.scenarios.length,replay,execute])
  function closeRecovery() {
    setLocalSession(null); setBoundaryKey(k=>k+1); setResult(null); setServiceError('')
    requestAnimationFrame(()=>document.getElementById('operation')?.focus())
  }
  const title = view === 'application' ? 'Business application' : 'Incident overview'
  return <div className={styles.main + ' shell'}>
    <a className="skip" href="#main-content" onClick={e=>{e.preventDefault(); document.getElementById('main-content')?.focus()}}>Skip to content</a>
    <aside className="sidebar"><div className="brand"><span className={styles.brand}><Pulse24Regular/></span><div><b>Recovery console</b><span>Exception-driven recovery</span></div></div>
      <nav aria-label="Workspace"><a href="#overview" aria-current={view === 'overview' ? 'page' : undefined}><Grid20Regular/>Incident overview</a>
        <a href="#application" aria-current={view === 'application' ? 'page' : undefined}><Apps20Regular/>Business application</a></nav>
      <div className="side-version"><Branch20Regular/><div><small>Active release</small><code>{data.activeSha.slice(0,10) || 'Unloaded'}</code></div></div>
    </aside>
    <div className="workspace"><header className="topbar"><div className="crumb">Workspace<ChevronRight16Regular/><b>{title}</b></div>
      <span className={'connection ' + (connected ? 'online' : '')}><i/>{connected ? 'Live connection' : 'Connecting'}</span></header>
      <main id="main-content" tabIndex={-1}>
        {systemError && <div role="status" className="service-warning">{systemError} <Button size="small" onClick={()=>void refresh()}>Retry</Button></div>}
        {loading ? <p role="status">Loading the local workspace…</p> :
        <RecoveryBoundary key={boundaryKey} capture={error=>void sdk.capture(error)} fallback={session ? <RecoveryCard session={session} close={closeRecovery}/> : <p role="status">Opening incident…</p>}>
        {view === 'overview' ? <Overview data={data} openApp={()=>to('application')}/> : <BusinessApp data={data} enabled={enabled} setEnabled={value=>{localStorage.setItem('edr:enabled',String(value));setEnabledState(value)}}
          session={session} close={closeRecovery} selected={selected} select={id=>{setSelected(id);setResult(null);setServiceError('')}} run={()=>void execute(data.scenarios.find(s=>s.id===selected)?.id ?? data.scenarios[0]?.id)}
          result={result} busy={busy} replayed={replayed} serviceError={serviceError}/>}</RecoveryBoundary>}
      </main><footer>Local environment<span>Recovery SLA · {formatDuration(data.slaMs)}</span></footer>
    </div></div>
}

function App() {
  const [dark,setDark] = useState(()=>matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(()=>{
    const query=matchMedia('(prefers-color-scheme: dark)')
    const change=()=>setDark(query.matches)
    query.addEventListener('change',change)
    return ()=>query.removeEventListener('change',change)
  },[])
  return <FluentProvider theme={dark ? webDarkTheme : webLightTheme}><Console/></FluentProvider>
}
createRoot(document.getElementById('root')!).render(<App/>)

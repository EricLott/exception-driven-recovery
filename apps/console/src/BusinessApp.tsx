import { useEffect, useRef, useState } from 'react'
import { Button, Select, Switch } from '@fluentui/react-components'
import { ArrowClockwise20Regular, ArrowRight20Regular, CheckmarkCircle20Regular, ShieldCheckmark20Regular } from '@fluentui/react-icons'
import { ApplicationFault, type Fault } from '../../../packages/sdk/src'
import type { Session } from '../../../packages/sdk/src/session'
import { formatDuration, type Dashboard } from './api'

type RunResult = { ok: true; value: unknown; sha: string } | { ok: false; error: Fault; sha: string }
export const outputFor = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value, null, 2)
const categories: Record<string,string> = {
  'null-reference':'Null reference','undefined-property':'Undefined property','calculation':'Calculation logic',
  'invalid-api':'Invalid API response','unexpected-structure':'Unexpected structure',boundary:'Boundary condition',
  'multiple-files':'Multiple files','high-risk':'Policy escalation','sla-expiry':'SLA expiry',regression:'Regression rejection',
  concurrent:'Concurrent occurrences',rollback:'Deployment rollback',
}

export function RecoveryCard({ session, close }: { session: Session; close(): void }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => { heading.current?.focus() }, [session.terminal])
  useEffect(() => {
    if (session.terminal) return
    const timer = setInterval(() => setNow(Date.now()),250)
    return () => clearInterval(timer)
  },[session.terminal])
  const seconds = Math.max(0, Math.ceil((session.deadline-now)/1000))
  const title = session.terminal === 'disabled' ? 'Application stopped' : session.terminal === 'expired' ? 'Recovery time expired' :
    session.terminal === 'unavailable' ? 'Recovery service unavailable' : session.terminal === 'release' ? 'Corrected release unverified' :
    session.terminal ? 'This operation needs review' : 'Recovering your operation'
  const description = session.terminal === 'disabled' ? 'EDR was off. The operation ended when the exception occurred.' :
    session.terminal === 'expired' ? 'The application has stopped waiting. You can follow the repair in the incident queue.' :
    session.terminal === 'unavailable' ? 'The incident service could not accept this report.' :
    session.terminal === 'release' ? 'Automatic reload stopped. Check the deployment evidence for this incident.' :
    session.terminal ? 'The repair stopped before the application could reload.' :
    'Keep this tab open. It will reload and repeat the read-only operation after a verified repair.'
  return <section className={'recovery-card ' + (session.terminal ? 'terminal' : '')} aria-label="Session recovery">
    <div className="recovery-symbol" aria-hidden="true">{session.terminal ? '!' : <ArrowClockwise20Regular/>}</div>
    <div className="recovery-content"><h2 tabIndex={-1} ref={heading}>{title}</h2><p>{description}</p>
      {!session.terminal && <div className="clock"><span role="status">{session.stage}</span><b aria-label="SLA countdown">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</b></div>}
      {session.terminal !== 'disabled' && <p className="incident-ref">{session.incidentId ? 'Incident ' : 'Local reference '}<code>{session.reference}</code></p>}
      {session.terminal && <Button onClick={close}>Return to operation</Button>}
    </div></section>
}

export function BusinessApp({ data, enabled, setEnabled, session, close, selected, select, run, result, busy, replayed, serviceError }: {
  data: Dashboard; enabled: boolean; setEnabled(value:boolean):void; session:Session|null; close():void;
  selected:string; select(id:string):void; run():void; result: Extract<RunResult,{ok:true}>|null;
  busy:boolean; replayed:boolean; serviceError:string
}) {
  const scenario = data.scenarios.find(s=>s.id===selected) ?? data.scenarios[0]
  return <>
    <div className="page-head"><div><h1>Business application</h1><p>Run a sample account, warehouse, or finance operation against the active release.</p></div></div>
    <div className="workbench-grid"><section className="panel operation">
      <div className="panel-head"><div><h2>Operations desk</h2><p>Choose a read-only business operation.</p></div></div>
      <div className="operation-body"><label htmlFor="operation">Business operation</label>
        <Select id="operation" value={scenario?.id ?? ''} disabled={!!session || busy} onChange={(_,v)=>select(v.value)}>{data.scenarios.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</Select>
        {scenario && <><p>{scenario.description}</p><h3>Request data</h3>
          <pre className="payload">{scenario.input === undefined ? 'Request data unavailable' : JSON.stringify(scenario.input,null,2)}</pre>
          <div className="operation-actions"><Button appearance="primary" disabled={!!session || busy} onClick={run} icon={<ArrowRight20Regular/>} iconPosition="after">{busy ? 'Running operation' : 'Run operation'}</Button>
          <span>{categories[scenario.id]}</span></div></>}
      </div></section>
      <aside className="panel recovery-mode"><div className="panel-head"><div><h2>Recovery settings</h2></div><ShieldCheckmark20Regular/></div><div className="operation-body">
        <Switch label="Enable EDR" checked={enabled} disabled={!!session || busy} onChange={(_,d)=>setEnabled(d.checked)}/>
        <p>{enabled ? 'An unhandled exception opens an incident and starts an autonomous repair.' : 'An unhandled exception stops this operation immediately.'}</p>
        <dl className="setting-values"><div><dt>Recovery SLA</dt><dd>{formatDuration(data.slaMs)}</dd></div><div><dt>Release mode</dt>
          <dd>{data.releaseMode === 'report-only' ? 'Report only' : data.releaseMode === 'validate-only' ? 'Validate only' : 'Local staging'}</dd></div></dl>
      </div></aside>
    </div>
    {session && <RecoveryCard session={session} close={close}/>}
    {serviceError && !session && <div className="service-warning" role="alert">{serviceError}</div>}
    {result && !session && <section className="panel result" aria-live="polite"><div className="panel-head"><div><h2>{replayed ? 'Operation recovered' : 'Operation completed'}</h2>
      <p>{replayed ? 'The application reloaded and repeated the operation on the corrected release.' : 'The active release returned a result.'}</p></div><CheckmarkCircle20Regular/></div>
      <div className="operation-body"><h3>Result</h3><pre className="payload">{outputFor(result.value)}</pre><p>Release <code>{result.sha.slice(0,10)}</code></p></div></section>}
  </>
}

export function throwApplicationFault(response: Extract<RunResult,{ok:false}>, scenarioId: string, readOnly: boolean) {
  throw new ApplicationFault(response.error, { scenarioId, sha: response.sha, readOnly })
}
export type { RunResult }

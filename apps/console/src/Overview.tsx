import { useEffect, useState, type ReactNode } from 'react'
import { Button, Select } from '@fluentui/react-components'
import { ArrowRight20Regular, CheckmarkCircle20Regular, Clock20Regular, Pulse20Regular, ShieldCheckmark20Regular } from '@fluentui/react-icons'
import type { Incident } from '../../../packages/sdk/src'
import { finalStates, formatDuration, getName, prettyTime, request, type Dashboard } from './api'

const stages = ['Detected', 'Diagnosing', 'Remediating', 'Validating', 'Deploying']
const phases = [['localizationMs', 'Fault localization'], ['agentMs', 'Agent execution'], ['validationMs', 'Validation'], ['deploymentMs', 'Deployment']]
const percent = (part: number, all: number) => all ? Math.round(100 * part / all) + '%' : '—'
const isActive = (i: Incident) => !finalStates.has(i.state) && i.state !== 'SLA Expired'

export function State({ state }: { state: string }) {
  const color = state === 'Recovered' ? 'green' : state === 'Escalated' || state === 'SLA Expired' ? 'amber' : state === 'Failed' ? 'red' : 'blue'
  return <span className={'state ' + color}><i aria-hidden="true"/>{state}</span>
}

function Metric({ title, value, note, icon }: { title: string; value: string; note: string; icon: ReactNode }) {
  return <div className="metric"><div className="metric-title">{title}<span aria-hidden="true">{icon}</span></div><strong>{value}</strong><small>{note}</small></div>
}

function Details({ incident:summary }: { incident: Incident }) {
  const [tab, setTab] = useState('Timeline')
  const [full,setFull] = useState<Incident|null>(null)
  const [failed,setFailed] = useState(false)
  const [retry,setRetry] = useState(0)
  useEffect(()=>{
    let current = true
    setFailed(false)
    request<{incident:Incident}>('/api/incidents/'+encodeURIComponent(summary.id))
      .then(r=>{if(current) setFull(r.incident)})
      .catch(()=>{if(current) setFailed(true)})
    return ()=>{current=false}
  },[summary.id,summary.state,summary.occurrences,summary.userState,retry])
  const incident = full ?? summary
  const result = incident.result
  const usage = result?.usage
  const tokens = usage?.inputTokens != null && usage.outputTokens != null
    ? (usage.inputTokens + usage.outputTokens).toLocaleString() : '—'
  const issue = incident.issue as { id?: unknown; number?: unknown; url?: unknown } | string | null
  const issueLabel = typeof issue === 'string' ? issue : issue?.number ?? issue?.id
  return <section className="panel detail" aria-label="Incident detail">
    <div className="panel-head"><div><h2>Incident detail</h2><code>{summary.id}</code></div><State state={summary.state}/></div>
    {failed && <p className="empty-inline" role="status">Incident detail is unavailable. <Button onClick={()=>setRetry(n=>n+1)}>Retry</Button></p>}
    {!full && !failed && <p className="empty-inline" role="status">Loading incident evidence…</p>}
    <div className="detail-tabs" aria-label="Incident detail views">{['Timeline','Evidence','Source changes'].map(t =>
      <button key={t} type="button" aria-pressed={t === tab} onClick={() => setTab(t)}>{t}</button>)}</div>
    {tab === 'Timeline' && <ol className="timeline">{incident.timeline.map((e, n) =>
      <li key={n}><span className="time">{prettyTime(e.at)}</span><div><b>{e.state}</b><p>{e.message}</p></div></li>)}</ol>}
    {tab === 'Evidence' && <div className="evidence">
      <p>{result?.rootCause || 'The root cause will appear when the agent returns its diagnosis.'}</p>
      <dl>{[
        ['Policy confidence', result?.confidence != null ? percent(result.confidence, 1) : '—'],
        ['Risk', result?.risk ?? '—'], ['Agent estimate', result?.agentConfidence != null ? percent(result.agentConfidence, 1) : '—'],
        ['Provider',result?.provider ?? '—'], ['Model', result?.model ?? '—'], ['Repair source',result?.repairSource ?? '—'],
        ['Tokens', tokens], ['Estimated cost', usage?.estimatedCost != null ? '$' + usage.estimatedCost.toFixed(5) : '—'],
        ['Occurrences', incident.occurrences], ['Deployed source', incident.sha], ['Fingerprint', incident.fingerprint], ['Issue reference', issueLabel ?? '—'],
        ['Session outcome', incident.userState], ...phases.map(([key, label]) => [label, formatDuration(incident.phases[key])]),
      ].map(([label, value]) => <div key={String(label)}><dt>{String(label)}</dt><dd>{String(value)}</dd></div>)}</dl>
      {result?.checks?.length ? <><h3>Validation checks</h3><ul className="checks">{result.checks.map((c,index)=>
        <li key={index}><span className={'state ' + (c.passed ? 'green' : 'red')}>{c.passed ? 'Passed' : 'Failed'}</span><span>{c.name}</span></li>)}</ul></> : null}
      {result?.reason && <p>{result.reason}</p>}</div>}
    {tab === 'Source changes' && (result?.diff ? <pre className="diff">{result.diff.split('\n').map((line, n) =>
      <span className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''} key={n}>{line}{'\n'}</span>)}</pre> :
      <p className="empty-inline">No source changes have been recorded for this incident.</p>)}
  </section>
}

export function Overview({ data, openApp }: { data: Dashboard; openApp(): void }) {
  const [filter, setFilter] = useState('All incidents')
  const [selected, setSelected] = useState('')
  const [page, setPage] = useState(0)
  const active = data.incidents.filter(isActive)
  const { recovered, recoveryDurationMsSum, withinSlaRecovered, states } = data.metrics
  const closed = recovered + (states.Escalated ?? 0) + (states.Failed ?? 0)
  const filtered = data.incidents.filter(i => filter === 'All incidents' || (filter === 'Active' ? isActive(i) : i.state === filter))
  const pages = Math.max(1, Math.ceil(filtered.length / 6))
  const currentPage = Math.min(page, pages - 1)
  const rows = filtered.slice(currentPage * 6, currentPage * 6 + 6)
  const current = rows.find(i => i.id === selected) ?? rows[0]
  const pipeline = current ?? active[0]
  useEffect(() => setPage(0), [filter])
  return <>
    <div className="page-head"><div><h1>Incident overview</h1><p>Monitor exceptions, repairs, and local deployments.</p></div>
      <Button appearance="primary" icon={<ArrowRight20Regular/>} iconPosition="after" onClick={openApp}>Open application</Button></div>
    {data.workers && <section className="worker-status" aria-label="Repair workers">
      <strong>{!data.workers.accepting ? 'Intake draining' : !data.workers.releaseReady ? 'Release needs review' :
        !data.workers.capacity ? 'Queue full' : 'Intake open'}</strong>
      <span>{data.workers.running} of {data.workers.limit} workers active</span><span>{data.workers.queued} queued</span>
      <a href="/api/ready">Readiness probe</a><a href="/metrics">Service metrics</a>
    </section>}
    <section className="metrics" aria-label="Recovery metrics">
      <Metric title="Active incidents" value={String(data.totalIncidents - closed)} note={`${data.totalIncidents} total incidents`} icon={<Pulse20Regular/>}/>
      <Metric title="Autonomous recovery" value={percent(recovered,closed)} note={`${recovered} of ${closed} closed incidents`} icon={<ShieldCheckmark20Regular/>}/>
      <Metric title="Average recovery" value={recovered ? formatDuration(recoveryDurationMsSum/recovered) : '—'} note="Across recovered incidents" icon={<Clock20Regular/>}/>
      <Metric title="SLA compliance" value={percent(withinSlaRecovered,closed)} note={`${formatDuration(data.slaMs)} recovery target`} icon={<CheckmarkCircle20Regular/>}/>
    </section>
    <section className="panel pipeline">
      <div className="panel-head"><div><h2>Recovery pipeline</h2><p>{pipeline ? getName(data.scenarios,pipeline.scenarioId) : 'Waiting for an application exception'}</p></div>
        {pipeline ? <State state={pipeline.state}/> : <span className="state quiet"><i/>Ready</span>}</div>
      <ol className="stages" aria-label="Remediation progress">{stages.map((s, n) => {
        const reached = pipeline?.timeline?.some(e => e.state === s)
        return <li className={pipeline?.state === s ? 'current' : reached ? 'done' : ''} key={s}><span aria-hidden="true" className="stage-number">{String(n+1).padStart(2,'0')}</span><span>{s}</span></li>
      })}</ol>
    </section>
    <section className="panel queue">
      <div className="panel-head"><div><h2>Incident queue <span className="count">{data.totalIncidents}</span></h2>
        {data.totalIncidents > data.incidents.length && <p>Showing the latest {data.incidents.length} incidents.</p>}</div>
        <Select aria-label="Filter incident queue" value={filter} onChange={(_,v)=>setFilter(v.value)}>{['All incidents','Active','Recovered','Escalated','Failed'].map(f=><option key={f}>{f}</option>)}</Select></div>
      <div className="table-wrap"><table><thead><tr><th scope="col">Business operation</th><th scope="col">Status</th><th scope="col">Opened</th><th scope="col">Duration</th></tr></thead>
        <tbody>{rows.map(i => <tr key={i.id} className={current?.id === i.id ? 'selected' : ''}><td><button type="button" aria-label={`Inspect ${i.id}: ${getName(data.scenarios,i.scenarioId)}`} onClick={()=>setSelected(i.id)}>{getName(data.scenarios,i.scenarioId)}</button><code>{i.id}</code></td>
          <td><State state={i.state}/></td><td>{prettyTime(i.createdAt)}</td><td>{i.finishedAt ? formatDuration(i.finishedAt-i.createdAt) : 'In progress'}</td></tr>)}</tbody></table></div>
      {!rows.length && <div className="queue-empty"><span className="empty-icon"><Pulse20Regular/></span><div><h3>{data.incidents.length ? 'No matching incidents' : 'The queue is clear'}</h3>
        <p>{data.incidents.length ? 'Choose another status to inspect an incident.' : 'Run a business operation to see its recovery record here.'}</p></div></div>}
      {pages > 1 && <div className="pager"><Button size="small" disabled={currentPage === 0} onClick={()=>setPage(currentPage-1)}>Previous</Button><small>{currentPage+1} of {pages}</small><Button size="small" disabled={currentPage+1 >= pages} onClick={()=>setPage(currentPage+1)}>Next</Button></div>}
    </section>
    {current && <Details key={current.id} incident={current}/>}
  </>
}

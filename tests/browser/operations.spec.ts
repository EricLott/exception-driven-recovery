import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { RecoveryStore } from '../../packages/core/memory.mjs'
import { createReadinessMonitor } from '../../apps/server/readiness-monitor.mjs'

test('readiness, admission, status stream limits and graceful drain reflect the live host', async ({ playwright },info) => {
  const hostRoot=path.resolve('.edr-browser')
  await mkdir(hostRoot,{recursive:true})
  const directory=await mkdtemp(path.join(hostRoot,'ops-'))
  const store = new RecoveryStore(directory)
  try {
    for (let i=0;i<105;i++) store.save({id:'HISTORY-'+i, fingerprint:'fixture-'+i, scenarioId:'browser',sha:'a'.repeat(40),
      state:'Failed',userState:'Failed',createdAt:i+1,deadline:500,finishedAt:200,occurrences:1,
      phases:{},timeline:[{at:200,state:'Failed',message:'Recorded failure'}],result:{diff:'sample detail payload'}})
  } finally { store.close() }
  const child = spawn(process.execPath,['--input-type=module','-e',
    "await import('./apps/server/main.mjs'); process.on('message', () => { process.disconnect(); process.emit('SIGTERM') })"],{
    env:{...process.env, EDR_DATA:directory, EDR_PORT:'0', EDR_ISSUES:'local', EDR_PROVIDER:'offline', EDR_RELEASE_MODE:'local',
      EDR_MAX_CONCURRENT:'1', EDR_MAX_QUEUED:'0', EDR_MAX_STREAMS:'1', EDR_SLA_MS:'3000'},
    stdio:['ignore','pipe','pipe','ipc'], windowsHide:true,
  })
  const exited = once(child,'exit')
  const lines = createInterface({input:child.stdout!})
  const controller = new AbortController()
  let diagnostics = ''
  child.stderr!.on('data',chunk => { diagnostics = (diagnostics + String(chunk)).slice(-2048) })
  try {
    const base = await Promise.race([
      (async () => {
        for await (const line of lines) {
          const match = /EDR is running at (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
          if (match) return match[1]
        }
        throw new Error('Local host stopped before becoming ready. ' + diagnostics)
      })(),
      exited.then(()=>{throw new Error('Local host exited. ' + diagnostics)}),
    ])
    const api = await playwright.request.newContext({baseURL:base})
    const notices:{key:string,status:number,event:{id:string;type:string;reason:string;state:string;at:number};receivedAt:number}[]=[]
    const sink=createServer(async (req,res)=>{
      const chunks=[]
      for await(const part of req) chunks.push(part)
      const event=JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const status=notices.length===0 ? 503 : 204
      notices.push({key:String(req.headers['idempotency-key']),event,status,receivedAt:Date.now()})
      res.writeHead(status); res.end()
    })
    sink.listen(0,'127.0.0.1')
    await once(sink,'listening')
    const options={source:base,receiver:'http://127.0.0.1:'+(sink.address() as AddressInfo).port+'/alerts',
      directory:info.outputPath('monitor'),retryMs:100}
    let monitor=createReadinessMonitor(options)
    try {
      expect(await monitor.tick()).toMatchObject({reason:'ready',pending:0})
      const snapshot = await (await api.get('/api/dashboard')).json()
      expect(snapshot.totalIncidents).toBe(105)
      expect(snapshot.incidents).toHaveLength(100)
      expect(snapshot.incidents[0].id).toBe('HISTORY-104')
      expect(JSON.stringify(snapshot)).not.toContain('sample detail payload')
      expect((await (await api.get('/api/incidents/HISTORY-0')).json()).incident.result.diff).toBe('sample detail payload')
      const stream = await fetch(base+'/api/events',{signal:controller.signal})
      expect(stream.status).toBe(200)
      const tooMany = await api.get('/api/events')
      expect(tooMany.status()).toBe(503)
      expect(await tooMany.json()).toMatchObject({code:'EDR_STREAM_LIMIT'})
      expect(tooMany.headers()['retry-after']).toBe('2')
      const report = async (id:string) => {
        const observed = await (await api.post('/api/run',{data:{scenarioId:id}})).json()
        expect(observed.ok).toBe(false)
        return api.post('/api/incidents',{data:{scenarioId:id,sha:observed.sha,error:observed.error}})
      }
      expect((await report('sla-expiry')).status()).toBe(202)
      const full = await report('calculation')
      expect(full.status()).toBe(503)
      expect(await full.json()).toMatchObject({code:'EDR_QUEUE_FULL'})
      const ready = await api.get('/api/ready')
      expect(ready.status()).toBe(503)
      expect(await ready.json()).toMatchObject({checks:{capacity:false},workers:{running:1,queued:0,limit:1}})
      expect((await api.get('/api/health')).status()).toBe(200)
      expect(await (await api.get('/metrics')).text()).toMatch(/^edr_sse_subscribers 1$/m)
      expect(await monitor.tick()).toMatchObject({reason:'queue_saturated',delivery:'retry',pending:1})
      monitor.close()
      monitor=createReadinessMonitor(options)
      await expect.poll(async ()=> (await monitor.tick()).delivery).toBe('acknowledged')
      await expect.poll(async ()=> (await monitor.tick()).reason,{timeout:25000}).toBe('ready')
      await expect.poll(async ()=>{await monitor.tick();return notices.filter(n=>n.status===204).map(n=>n.event.state)}).toEqual(['firing','resolved'])
      expect(notices.map(n=>[n.status,n.event.reason])).toEqual([[503,'queue_saturated'],[204,'queue_saturated'],[204,'ready']])
      expect(notices[0].key).toBe(notices[1].key)
      expect(notices[1].event).toEqual(notices[0].event)
      expect(notices[2].key).not.toBe(notices[1].key)
      expect(Object.keys(notices[1].event).sort()).toEqual(['at','id','reason','state','type'])
      await mkdir(info.outputDir,{recursive:true})
      await writeFile(info.outputPath('alert-evidence.json'),JSON.stringify({recordedAt:new Date().toISOString(),monitorRestarted:true,notifications:notices},null,2)+'\n')
      expect((await report('calculation')).status()).toBe(202)
      child.send('stop')
      await expect.poll(async ()=>(await (await api.get('/api/ready')).json()).checks.accepting).toBe(false)
      const drain = await api.post('/api/run',{data:{scenarioId:'calculation'}})
      expect(drain.status()).toBe(503)
      expect(await drain.json()).toMatchObject({code:'EDR_DRAINING'})
      controller.abort()
      expect((await exited)[0]).toBe(0)
    } finally { monitor.close(); sink.closeAllConnections(); await new Promise<void>(resolve=>sink.close(()=>resolve())); await api.dispose() }
  } finally {
    controller.abort()
    lines.close()
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
})

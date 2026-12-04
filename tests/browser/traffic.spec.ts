import { expect, test } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'

test('a disconnected status stream recovers under bounded mixed traffic', async ({ page, request },info) => {
  test.setTimeout(90000)
  let blockedStreams = 0
  await page.route('**/api/events',route => { blockedStreams++; return route.abort('failed') })
  await page.goto('/#application')
  await page.getByLabel('Business operation').selectOption('unexpected-structure')
  const operations = [
    {name:'health', call:()=>request.get('/api/health')},
    {name:'dashboard', call:()=>request.get('/api/dashboard')},
    {name:'metrics', call:()=>request.get('/metrics')},
    {name:'business-read', call:()=>request.post('/api/run',{data:{scenarioId:'unexpected-structure'}})},
  ]
  const clients = 4, cycles = 80, pauseMs = 200
  const elapsed: Record<string,number[]> = Object.fromEntries(operations.map(o=>[o.name,[]]))
  const start = performance.now()
  const load = Array.from({length:clients},async (_,client)=>{
    for (let cycle=0;cycle<cycles;cycle++) {
      const operation = operations[(client+cycle)%operations.length]
      const begin = performance.now()
      const response = await operation.call()
      expect(response.status()).toBe(200)
      await response.body()
      elapsed[operation.name].push(performance.now()-begin)
      await response.dispose()
      if (cycle+1<cycles) await new Promise(resolve=>setTimeout(resolve,pauseMs))
    }
  })
  let replayMs = 0
  const recovery = async () => {
    await page.getByRole('button',{name:'Run operation'}).click()
    await expect(page.getByRole('heading',{name:'Recovering your operation'})).toBeVisible()
    await expect(page.getByRole('heading',{name:'Operation recovered'})).toBeVisible({timeout:60000})
    await expect(page.locator('section.result pre')).toHaveText('B-12')
    expect(await page.evaluate(()=>(performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type)).toBe('reload')
    replayMs = Math.round(performance.now()-start)
  }
  await Promise.all([...load,recovery()])
  expect(blockedStreams).toBeGreaterThan(0)
  const summaries = operations.map(({name})=>{
    const times=elapsed[name].sort((a,b)=>a-b)
    const rank=(q:number)=>Number(times[Math.ceil(times.length*q)-1].toFixed(1))
    return { operation:name, successfulRequests:times.length, medianMs:rank(.5), p95Ms:rank(.95), maxMs:rank(1) }
  })
  const result={ recordedAt:new Date().toISOString(), clients, requestsPerClient:cycles, pauseBetweenRequestsMs:pauseMs,
    durationMs:Math.round(performance.now()-start), observedReplayMs:replayMs, blockedStreams, results:summaries }
  await mkdir(info.outputDir,{recursive:true})
  const artifact=info.outputPath('traffic-evidence.json')
  await writeFile(artifact,JSON.stringify(result,null,2)+'\n')
  await info.attach('traffic-evidence',{path:artifact,contentType:'application/json'})
})

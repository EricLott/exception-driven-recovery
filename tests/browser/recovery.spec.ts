import { expect, test } from '@playwright/test'

test.describe.configure({ mode: 'serial', timeout: 150000 })

test('EDR switch changes the user outcome and a verified repair reloads the operation', async ({ page, request },testInfo) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name:'Incident overview' })).toBeVisible()
  await page.getByRole('button', { name:'Open application' }).click()
  await expect(page.getByLabel('Business operation')).toHaveValue('null-reference')
  await page.getByRole('switch', { name:'Enable EDR' }).uncheck()
  const incidentsBefore = (await (await request.get('/api/dashboard')).json()).incidents.length
  await page.getByRole('button', { name:'Run operation' }).click()
  await expect(page.getByRole('heading', { name:'Application stopped' })).toBeVisible()
  expect((await (await request.get('/api/dashboard')).json()).incidents).toHaveLength(incidentsBefore)
  await page.getByRole('button', { name:'Return to operation' }).click()
  await page.getByRole('switch', { name:'Enable EDR' }).check()
  await page.getByRole('button', { name:'Run operation' }).click()
  await expect(page.getByRole('heading', { name:'Recovering your operation' })).toBeVisible()
  await expect(page.getByLabel('SLA countdown')).toBeVisible()
  await expect(page.getByRole('heading', { name:'Operation recovered' })).toBeVisible({ timeout:120000 })
  await expect(page.locator('section.result pre')).toHaveText('West desk')
  expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type)).toBe('reload')
  await page.getByRole('link', { name:'Incident overview' }).click()
  await expect(page.getByRole('heading', { name:'Incident detail' })).toBeVisible()
  await page.screenshot({path:testInfo.outputPath('incident-overview.png'),fullPage:true})
  await page.getByRole('button', { name:'Source changes' }).click()
  await expect(page.locator('pre.diff')).toContainText('owner')
  await page.getByRole('button', { name:'Evidence' }).click()
  await expect(page.getByText('Fault localization', { exact:true })).toBeVisible()
})

test('a restricted repair gives the user an incident reference', async ({ page }) => {
  await page.goto('/#application')
  await page.getByLabel('Business operation').selectOption('high-risk')
  await page.getByRole('button', { name:'Run operation' }).click()
  await expect(page.getByRole('heading', { name:'This operation needs review' })).toBeVisible({timeout:120000})
  await expect(page.locator('.incident-ref')).toContainText('EDR-')
})

test('simultaneous occurrences share one incident and repair', async ({ page, request }) => {
  await page.goto('/#application')
  await page.getByLabel('Business operation').selectOption('concurrent')
  await page.getByRole('button', { name:'Run operation' }).click()
  await expect(page.getByRole('heading', { name:'Operation recovered' })).toBeVisible({timeout:120000})
  const rows = (await (await request.get('/api/dashboard')).json()).incidents.filter((i: {scenarioId:string})=> i.scenarioId==='concurrent')
  expect(rows).toHaveLength(1)
  expect(rows[0].occurrences).toBe(2)
})

test('overview and all business operations remain available on a narrow screen', async ({ page },testInfo) => {
  await page.setViewportSize({ width:320, height:740 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name:'Incident overview' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await page.screenshot({path:testInfo.outputPath('incident-overview-mobile.png'),fullPage:true})
  await page.getByRole('link', { name:'Business application' }).click()
  await expect(page.getByLabel('Business operation').locator('option')).toHaveCount(12)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('two affected tabs reload after a single shared repair', async ({ context, page, request }) => {
  const second = await context.newPage()
  const tabs = [page,second]
  let reports = 0
  let bothReported!: () => void
  const barrier = new Promise<void>(resolve => { bothReported = resolve })
  // Both deployed sessions must have seen the original fault before either submits it.
  await context.route('**/api/incidents',async route => {
    if (++reports === 2) bothReported()
    await barrier
    await route.continue()
  })
  await Promise.all(tabs.map(async tab => {
    await tab.goto('/#application')
    await tab.getByLabel('Business operation').selectOption('undefined-property')
    await tab.getByRole('button',{name:'Run operation'}).click()
    await expect(tab.getByRole('heading',{name:'Operation recovered'})).toBeVisible({timeout:120000})
    await expect(tab.locator('section.result pre')).toHaveText('LOCAL')
    expect(await tab.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type)).toBe('reload')
  }))
  const records = (await (await request.get('/api/dashboard')).json()).incidents.filter((i:{scenarioId:string})=>i.scenarioId==='undefined-property')
  expect(records).toHaveLength(1)
  expect(records[0].occurrences).toBe(2)
})

test('the real 120-second deadline ends the user session while background repair completes', async ({ page, request },testInfo) => {
  test.setTimeout(175000)
  await page.goto('/#application')
  await page.getByLabel('Business operation').selectOption('sla-expiry')
  await page.getByRole('button', { name:'Run operation' }).click()
  await expect(page.getByRole('heading',{name:'Recovering your operation'})).toBeVisible()
  await expect(page.getByLabel('SLA countdown')).toBeVisible()
  const reference = page.locator('.incident-ref code')
  await expect(reference).toHaveText(/^EDR-/)
  const id = await reference.innerText()
  await page.screenshot({path:testInfo.outputPath('awaiting-repair.png'),fullPage:true})
  await expect(page.getByRole('heading',{name:'Recovery time expired'})).toBeVisible({timeout:135000})
  await expect(reference).toHaveText(id)
  await expect.poll(async () => (await (await request.get('/api/incidents/'+id)).json()).incident.state,{timeout:25000}).toBe('Recovered')
  const { incident } = await (await request.get('/api/incidents/'+id)).json()
  expect(incident.deadline-incident.createdAt).toBe(120000)
  expect(incident.finishedAt).toBeGreaterThanOrEqual(incident.deadline)
  expect(incident.userState).toBe('SLA Expired')
  await expect(page.getByRole('heading',{name:'Recovery time expired'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'Operation recovered'})).toHaveCount(0)
  await page.screenshot({path:testInfo.outputPath('terminal-deadline.png'),fullPage:true})
})

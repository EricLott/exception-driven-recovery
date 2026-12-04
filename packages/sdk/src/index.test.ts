import { describe, expect, it } from 'vitest'
import { fingerprint, sanitizeFault, sessionOutcome, type Incident } from './index'

describe('browser capture and session deadlines', () => {
  it('strips message data, absolute paths, URL query values, arguments and unrecognized lines', async () => {
    const error = new TypeError('Cannot read properties of null (reading private-id)')
    error.stack = 'TypeError: private-id\n    at ownerName (/Users/client-id/work/owner.ts:2:3)\n    at https://internal.example/app.js?session=private-id:10:5\nprivate-id'
    const safe = sanitizeFault(error)
    expect(safe.message).toBe('Cannot read properties of null')
    expect(safe.stack).toContain('owner.ts:2:3')
    expect(safe.stack).toContain('app.js:10:5')
    expect(JSON.stringify(safe)).not.toMatch(/private-id|client-id|internal.example/)
    expect(await fingerprint(safe,'a')).toBe(await fingerprint(safe,'a'))
    expect(await fingerprint(safe,'a')).not.toBe(await fingerprint(safe,'b'))
  })
  const incident = {state:'Validating',userState:'Recovering',deadline:100} as Incident
  it('keeps a terminal user outcome after late background recovery', () => {
    expect(sessionOutcome(incident,99)).toBe('waiting')
    expect(sessionOutcome(incident,100)).toBe('expired')
    expect(sessionOutcome({...incident,state:'Recovered',userState:'SLA Expired',finishedAt:140},150)).toBe('expired')
    expect(sessionOutcome({...incident,state:'Recovered',userState:'Recovered',finishedAt:90},101)).toBe('reload')
  })
})

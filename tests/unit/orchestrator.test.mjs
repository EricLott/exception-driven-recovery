import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRecovery, canTransition } from '../../packages/core/orchestrator.mjs';
import { RecoveryStore } from '../../packages/core/memory.mjs';
import { fingerprint, sanitizeError } from '../../packages/core/telemetry.mjs';
import { GitHubIssues } from '../../packages/core/issues.mjs';

const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive:true,force:true });
});
async function folder() {
  const directory = await mkdtemp(join(tmpdir(),'edr-unit-'));
  directories.push(directory);
  return directory;
}
it('drops raw exception text, absolute paths and browser application data', () => {
  const error = sanitizeError({name:'Unexpected token=123',message:'account=user@example.com',
    stack:'untrusted\n at run (https://user.example.com/private/email/main.js:11:8)'});
  expect(error).toEqual({name:'Error',message:'Application exception',stack:'Error\n    at main.js:11:8'});
  expect(fingerprint('a','op',error)).not.toBe(fingerprint('b','op',error));
});
it('permits sequential progress and terminal outcomes', () => {
  for (const [from,to] of [['Detected','Diagnosing'],['Validating','Escalated'],['Deploying','Failed']]) expect(canTransition(from,to)).toBe(true);
  for (const [from,to] of [['Detected','Deploying'],['Recovered','Remediating'],['SLA Expired','Deploying']]) expect(canTransition(from,to)).toBe(false);
});
it('prevents a second writer and reconciles interrupted work on restart', async () => {
  const directory=await folder();
  const store=new RecoveryStore(directory);
  expect(()=>new RecoveryStore(directory)).toThrow(/running EDR host/);
  store.save({id:'EDR-stale',fingerprint:'f',createdAt:1,deadline:2,state:'Deploying',userState:'Recovering',timeline:[]});
  store.close();
  const svc=await createRecovery({directory,runtime:{activeSha:()=> 'a'}});
  try {
    const i=svc.store.get('EDR-stale');
    expect([i.state,i.userState]).toEqual(['Escalated','SLA Expired']);
    const a=svc.report({sha:'a',scenarioId:'browser',error:{},context:{hidden:'private value'}});
    const b=svc.report({sha:'a',scenarioId:'browser',error:{}});
    expect(a.id).toBe(b.id);
    const completed=await svc.wait(a.id);
    expect(completed.occurrences).toBe(2);
    expect(completed.state).toBe('Escalated');
    expect(JSON.stringify(completed)).not.toContain('private value');
    expect(completed.issue.updates.map(u=>u.state)).toEqual(['Diagnosing','Escalated']);
    expect(()=>svc.report({scenarioId:'null-reference',sha:'a',error:{}})).toThrow(/observed failure/);
  } finally { await svc.close(); }
});
it('uses the configured GitHub issue and closes it on recovery', async () => {
  const send=vi.fn(async ()=>({ok:true,json:async()=>({number:42,html_url:'https://github.com/example/lab/issues/42'})}));
  const provider=new GitHubIssues({repository:'example/lab', token:'test-token',fetchImpl:send});
  const issue=await provider.create({id:'EDR-1',fingerprint:'abc',sha:'def'});
  await provider.update(issue,{state:'Recovered',message:'Active.'});
  expect(send.mock.calls.map(([url,init])=>[new URL(url).pathname,init.method])).toEqual([
    ['/repos/example/lab/issues','POST'],['/repos/example/lab/issues/42/comments','POST'],['/repos/example/lab/issues/42','PATCH']]);
});

it('bounds work, keeps duplicates on one job, and stops accepting work during drain', async () => {
  const directory = await folder();
  const latch = Promise.withResolvers();
  const create = vi.fn(async () => { await latch.promise; return { number: 1 }; });
  const svc = await createRecovery({ directory, runtime: { activeSha: () => 'a' },
    maxConcurrent: 1, maxQueued: 1, issues: { create, update: async issue => issue } });
  const report = line => svc.report({ sha: 'a', error: { name: 'Error', stack: 'Error\n at demo.js:' + line + ':1' } });
  try {
    const first = report(1);
    const queued = report(2);
    expect(svc.status()).toEqual({ accepting: true, queued: 1, running: 1, limit: 1 });
    expect(report(2).id).toBe(queued.id);
    expect(report(2).occurrences).toBe(3);
    expect(() => report(3)).toThrow(expect.objectContaining({ code: 'EDR_QUEUE_FULL' }));
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    latch.resolve();
    await svc.wait(first.id);
    await svc.wait(queued.id);
    expect(svc.store.operationalMetrics()).toMatchObject({ states: { Escalated: 2 }, recovered: 0 });
    const drain = svc.close();
    expect(svc.status().accepting).toBe(false);
    expect(() => report(4)).toThrow(expect.objectContaining({ code: 'EDR_DRAINING' }));
    await drain;
  } finally { latch.resolve(); await svc.close(); }
});

it('resumes a persisted unstarted incident and preserves its expired user deadline', async () => {
  const directory = await folder();
  const store = new RecoveryStore(directory);
  store.save({ id: 'EDR-queued', fingerprint: 'unique', scenarioId: 'browser',
    sha: 'a', createdAt: 1, deadline: 2, state: 'Detected', userState: 'Recovering', timeline: [] });
  store.close();
  const svc = await createRecovery({ directory, runtime: { activeSha: () => 'a' } });
  try {
    const incident = await svc.wait('EDR-queued');
    expect(incident.timeline.map(item => item.state)).toEqual(['SLA Expired','Diagnosing','Escalated']);
    expect(incident.state).toBe('Escalated');
    expect(incident.userState).toBe('SLA Expired');
  } finally { await svc.close(); }
});

it('reconciles the exact already-active candidate after restart without deploying twice', async () => {
  const directory = await folder();
  const store = new RecoveryStore(directory);
  const createdAt = Date.now();
  for (const [id, candidateSha] of [['matching', 'approved'], ['stale', 'other']]) {
    store.save({ id, fingerprint: id, scenarioId: 'null-reference', sha: 'previous', createdAt,
      deadline: createdAt + 30000, state: 'Deploying', userState: 'Recovering',
      result: { candidateSha }, timeline: [] });
  }
  store.close();
  const invoke = vi.fn(() => 'West desk');
  const deploy = vi.fn();
  const svc = await createRecovery({ directory, runtime: { activeSha: () => 'approved', invoke, deploy } });
  try {
    expect(svc.store.get('matching')).toMatchObject({ state: 'Recovered',
      result: { deployment: { ok: true, activeSha: 'approved', previousSha: 'previous', rolledBack: false, reconciled: true } } });
    expect(svc.store.get('stale').state).toBe('Escalated');
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(deploy).not.toHaveBeenCalled();
  } finally { await svc.close(); }
});

it('coalesces a burst of reports without adding repair workers', async () => {
  const directory = await folder();
  const create = vi.fn(async () => ({ number: 1 }));
  const svc = await createRecovery({ directory, runtime: { activeSha: () => 'a' },
    maxConcurrent: 1, maxQueued: 0, issues: { create, update: async issue => issue } });
  try {
    const body = { sha: 'a', error: { name: 'Error', stack: 'Error\n at client.js:1:2' } };
    const ids = await Promise.all(Array.from({ length: 200 }, async () => svc.report(body).id));
    expect(new Set(ids).size).toBe(1);
    expect(svc.status()).toEqual({ accepting: true, running: 1, queued: 0, limit: 1 });
    expect((await svc.wait(ids[0])).occurrences).toBe(200);
    expect(create).toHaveBeenCalledTimes(1);
    expect(svc.store.recent(1)).toHaveLength(1);
    expect(svc.store.count()).toBe(1);
  } finally { await svc.close(); }
});

it('retains a sanitized server observation across restart without accepting an invented report', async () => {
  const directory = await folder();
  const runtime = { activeSha: () => 'a', invoke() { throw new TypeError('null tenant-secret'); } };
  const before = await createRecovery({ directory, runtime, releaseMode: 'report-only' });
  const failure = await before.invoke('null-reference');
  await before.close();

  const after = await createRecovery({ directory, runtime, releaseMode: 'report-only' });
  try {
    expect(() => after.report({ ...failure, sha: 'invented', scenarioId: 'null-reference' })).toThrow(/observed failure/);
    const accepted = after.report({ ...failure, scenarioId: 'null-reference' });
    const complete = await after.wait(accepted.id);
    expect(complete.error.message).toBe('Unexpected null value');
    expect(JSON.stringify(complete)).not.toContain('tenant-secret');
  } finally { await after.close(); }
});

it('does not reconcile a prepared shadow release until the authoritative target confirms it', async () => {
  const directory = await folder();
  const store = new RecoveryStore(directory);
  const createdAt = Date.now();
  store.save({ id: 'EDR-shadow', fingerprint: 'shadow', scenarioId: 'null-reference', createdAt,
    sha: 'old', deadline: createdAt + 30000, state: 'Deploying', userState: 'Recovering',
    result: { candidateSha: 'new' }, timeline: [] });
  store.close();
  const confirmDeployment = vi.fn(async () => false);
  const invoke = vi.fn(() => 'West desk');
  const svc = await createRecovery({ directory, runtime: { activeSha: () => 'new', invoke, confirmDeployment } });
  try {
    expect(svc.store.get('EDR-shadow').state).toBe('Escalated');
    expect(confirmDeployment).toHaveBeenCalledWith(expect.objectContaining({ candidateSha: 'new', previousSha: 'old' }));
    expect(invoke).not.toHaveBeenCalled();
  } finally { await svc.close(); }
});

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

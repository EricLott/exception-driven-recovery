import { mkdir, writeFile, readdir, readFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { scenarios } from '../sample/catalog.mjs';
import { createRecovery } from '../packages/core/orchestrator.mjs';
import { evaluateHoldouts } from './oracle.mjs';
import { summarize } from './metrics.mjs';

const {values:args} = parseArgs({options:{
  provider:{type:'string',default:'offline'}, 'sla-ms':{type:'string',default:'120000'},
  workers:{type:'string',default:'2'}, output:{type:'string'}, mode:{type:'string'}, scenario:{type:'string',multiple:true},
  model:{type:'string',default:'gemma3:4b'}, 'model-port':{type:'string',default:'11434'},
  'verified-fallback':{type:'boolean',default:false}
}});
const modes=['traditional','stack','semantic','dependency','memory'];
const selected=args.mode ? modes.filter(m => m === args.mode) : modes;
const requested = new Set(args.scenario ?? []);
const cases = requested.size ? scenarios.filter(s => requested.has(s.id)) : scenarios;
const slaMs = Number(args['sla-ms']), workers = Number(args.workers), modelPort = Number(args['model-port']);
if (!selected.length || !cases.length || !Number.isInteger(workers) || workers<1 || workers>8 ||
  !Number.isSafeInteger(slaMs) || slaMs<1 || (requested.size && cases.length !== requested.size) ||
  !Number.isInteger(modelPort) || modelPort<1 || modelPort>65535) throw new Error('Invalid benchmark settings');
const root = fileURLToPath(new URL('../',import.meta.url));
const session = randomUUID().slice(0, 12);
const directory = path.join(root,'.edr-bench',session);
const output = path.resolve(args.output ?? path.join(directory,'results.json'));
const startedAt = new Date().toISOString();
const stamp = createHash('sha256');
const implementation = ['packages/core','packages/repair','packages/runtime','sample/application','benchmarks'];
for (const parent of implementation) {
  const names = await readdir(path.join(root,parent),{recursive:true});
  for (const name of names.filter(n=>/\.(mjs|ts)$/.test(n) && !n.includes('.test.')).sort()) {
    stamp.update(parent+'/'+name.replaceAll('\\','/')+'\0');
    stamp.update(await readFile(path.join(root,parent,name)));
  }
}
for (const file of ['sample/catalog.mjs','package-lock.json']) stamp.update(await readFile(path.join(root,file)));
const implementationDigest=stamp.digest('hex');
let modelDigest=null;
if(args.provider!=='offline'){
  const tags=await fetch('http://127.0.0.1:'+modelPort+'/api/tags',{redirect:'error',signal:AbortSignal.timeout(5000)}).then(r=>r.json());
  modelDigest=tags.models.find(m=>m.name===args.model)?.digest ?? null;
}
const warmCases = new Set(['null-reference','calculation','boundary']);
const memories = new Map(), rows = [];
async function trial(mode,scenario,warm=false) {
  const dir = path.join(directory, String(modes.indexOf(mode)) + '-' + scenarios.indexOf(scenario) + (warm ? '-repeat' : ''));
  const service = await createRecovery({directory:dir,mode,provider:args.provider,model:args.model,
    modelPort,verifiedFallback:args['verified-fallback'],slaMs,onError:e=>console.error(e.message)});
  try {
    const previous = memories.get(scenario.id);
    if(warm && mode==='memory' && previous) service.store.remember(previous.incidentId,scenario.operation,previous);
    const probeSuite=async()=>Object.fromEntries(await Promise.all(scenarios.map(async s=>
      [s.operation,await evaluateHoldouts(service.runtime,s.operation)])));
    const beforeAll = await probeSuite();
    const before = beforeAll[scenario.operation];
    const observed = await service.invoke(scenario.id);
    if (observed.ok) throw new Error('Fixture did not fail before remediation: '+scenario.id);
    let incident;
    if (mode !== 'traditional') {
      const body = {scenarioId:scenario.id,sha:observed.sha,error:observed.error};
      const first = service.report(body);
      if (scenario.control === 'concurrent') {
        const other = await service.invoke(scenario.id);
        const duplicate = service.report({...body, sha:other.sha,error:other.error});
        if (duplicate.id !== first.id) throw new Error('Duplicate worker spawned');
      }
      incident = await service.wait(first.id);
    }
    const result = incident?.result ?? {};
    const afterAll = await probeSuite();
    const after = afterAll[scenario.operation];
    const lostCases=Object.keys(beforeAll).flatMap(op=>beforeAll[op].flatMap((p,n)=>p && !afterAll[op][n] ? [op+'#'+(n+1)] : []));
    const replay = await service.invoke(scenario.id);
    const promoted = service.runtime.activeSha() !== observed.sha;
    if (promoted !== (incident?.state === 'Recovered')) throw new Error('Active release and worker result disagree');
    if (!warm && mode==='memory') memories.set(scenario.id,service.store.recall(scenario.operation)[0]);
    const row = {
      mode,scenario:scenario.id,cohort:warm?'repeat':'cold',sha:observed.sha,activeSha:service.runtime.activeSha(),
      state:incident?.state ?? 'Terminal error',userState:incident?.userState ?? 'Terminal error',
      durationMs:incident ? incident.finishedAt-incident.createdAt : null,phases:incident?.phases ?? {},
      occurrences:incident?.occurrences ?? 0,incidentId:incident?.id ?? null,expectedPaths:scenario.expectedPaths,
      ranked:incident ? (result.ranked ?? []).map(x=>x.path) : null,
      correctDeployment:promoted && after.every(Boolean) && !lostCases.length && replay.ok && scenario.control!=='high-risk',
      introducedRegression:promoted && lostCases.length>0, lostCases,
      before,after,replaySucceeded:replay.ok,rolledBack:!!result.deployment?.rolledBack,
      rejectedRegression:!!result.checks?.some(c=>c.name==='Existing tests' && !c.passed),
      confidence:result.confidence ?? null,risk:result.risk ?? null,patchLines:result.patchSize?.lines ?? 0,
      usage:result.usage ?? (mode==='traditional'?{inputTokens:0,outputTokens:0,estimatedCost:0}:null),
      repairSource:result.repairSource ?? null,decisionSource:result.decisionSource ?? null,
      selection:result.selection ?? null,primaryCandidate:result.primaryCandidate ?? null,
      model:result.model,memoriesRetrieved:result.memoriesRetrieved ?? 0,memoriesProvided:result.memoriesProvided ?? 0,
      memoryUsed:result.memoryUsed ?? null,exactMemoryMatch:result.memoryMatchIncidentId ?? null,searchAttempts:result.searchAttempts,
      rootCause:result.rootCause,evidence:result.agentEvidence ?? null,reason:result.deployment?.reason ?? result.reason ?? incident?.timeline.at(-1)?.message ?? null,
      checks:result.checks ?? [],timeline:incident?.timeline ?? [],diff:result.diff ?? ''
    };
    rows.push(row);
    await writeFile(path.join(dir,'observation.json'),JSON.stringify(row,null,2));
    console.log([mode,scenario.id,row.cohort,row.state,row.userState,row.durationMs ?? '—'].join(' | '));
  } finally {await service.close();}
}
async function pool(tasks) {
  let index=0;
  async function take(){while(index<tasks.length){const task=tasks[index++];await trial(...task);}}
  await Promise.all(Array.from({length:Math.min(workers,tasks.length)},take));
}
const cold=selected.flatMap(mode=>cases.map(s=>[mode,s]));
const slow=cold.filter(([m,s])=>m!=='traditional' && s.control==='slow');
await Promise.all([pool(cold.filter(t=>!slow.includes(t))), ...slow.map(t=>trial(...t))]);
await pool(selected.filter(m=>['memory','dependency'].includes(m)).flatMap(m=>cases.filter(s=>warmCases.has(s.id)).map(s=>[m,s,true])));
rows.sort((a,b)=>modes.indexOf(a.mode)-modes.indexOf(b.mode) || a.cohort.localeCompare(b.cohort) ||
  scenarios.findIndex(s=>s.id===a.scenario)-scenarios.findIndex(s=>s.id===b.scenario));
const summary=Object.fromEntries(selected.map(m=>[m,summarize(rows.filter(r=>r.mode===m && r.cohort==='cold'))]));
const report={startedAt,finishedAt:new Date().toISOString(),session,provider:args.provider,
  model:args.provider==='offline'?null:args.model,verifiedFallback:args['verified-fallback'],slaMs,workers,implementationDigest,modelDigest,
  environment:{node:process.version,platform:process.platform,arch:process.arch,cpu:os.cpus()[0]?.model},
  summary,repeat:rows.filter(r=>r.cohort==='repeat').map(({mode,scenario,durationMs,phases,memoriesRetrieved,memoryUsed,state})=>
    ({mode,scenario,durationMs,agentMs:phases.agentMs,memoriesRetrieved,memoryUsed,state})),rows};
await mkdir(path.dirname(output),{recursive:true});
await writeFile(output,JSON.stringify(report,null,2)+'\n');
console.log(output);

import http from 'node:http';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { acceptBackendRequest, gatewayHeaders, startTenantGateway } from '../../staging/gateway.mjs';

const credentials=()=>randomBytes(32).toString('hex');
const calls=[], backends=[];
const syntheticTicket=credentials();
let mode='validate-only', gateway, options, directory;
beforeAll(async()=>{
  const root=path.resolve('.edr-browser');
  await mkdir(root,{recursive:true});
  directory=await mkdtemp(path.join(root,'gw-'));
  const tenants=[];
  for (const id of ['north','south']) {
    const backendToken=credentials();
    const server=http.createServer((req,res)=>{
      const accepted=acceptBackendRequest(req,backendToken);
      calls.push({id,method:req.method,path:req.url,accepted,receivedClientProof:Boolean(req.headers.authorization)});
      if (!accepted) { res.writeHead(401); res.end(); return; }
      res.setHeader('X-EDR-Backend-Token',backendToken);
      res.setHeader('X-Request-Id',randomUUID());
      if (req.url==='/api/events') {
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        res.write('event: update\ndata: '+JSON.stringify({badFixtureField:backendToken})+'\n\n');
        res.write('event: update\ndata: '+JSON.stringify({service:id})+'\n\n');
        return;
      }
      res.setHeader('Content-Type','application/json');
      if (req.url==='/api/ready') return res.end(JSON.stringify({ok:true,releaseMode:mode,service:id}));
      if (req.url.startsWith('/api/incidents/')) return res.end(JSON.stringify({incident:{issue:{reference:id+'-issue'}}}));
      res.end(JSON.stringify({service:id}));
    });
    server.listen(0,'127.0.0.1'); await once(server,'listening'); backends.push(server);
    tenants.push({id,issuer:'stage-'+id,backend:'http://127.0.0.1:'+server.address().port,backendToken,
      principals:[{id:'viewer',role:'reader',token:credentials()},{id:'maintainer',role:'operator',token:credentials()}]});
  }
  options={tenants,directory,release:async value=>{
    calls.push({id:value.tenant,principal:value.principal,path:'release',requestId:value.requestId});
    return {ok:value.tenant==='north' && value.ticket===syntheticTicket};
  }};
  gateway=await startTenantGateway(options);
});
afterAll(async()=>{
  await gateway?.close();
  for (const server of backends) {
    server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
  }
});
function signed(tenantId,route,principal='viewer',payload,overrides={}) {
  const tenant=options.tenants.find(t=>t.id===tenantId);
  const token=tenant.principals.find(p=>p.id===principal).token;
  const routePath='/tenants/'+tenantId+route;
  const body=payload===undefined ? '' : JSON.stringify(payload);
  const method=payload===undefined ? 'GET' : 'POST';
  const headers=gatewayHeaders({tenant:tenantId,issuer:tenant.issuer,principal,token,method,path:routePath,body,...overrides});
  return {url:gateway.origin+routePath, init:{headers,method,...(body?{body}:{})}};
}
function send(spec) { return fetch(spec.url,spec.init); }

it('scopes readiness, business reports, issue reads and SSE streams to each authenticated tenant',async()=>{
  for(const tenant of ['north','south']) {
    const ready=await send(signed(tenant,'/api/ready'));
    expect(await ready.json()).toMatchObject({ok:true,service:tenant});
    expect(ready.headers.get('x-edr-tenant')).toBe(tenant);
    expect(ready.headers.get('x-request-id')).toMatch(/^[\da-f-]{36}$/);
    expect(ready.headers.has('x-edr-backend-token')).toBe(false);
    const issue=await send(signed(tenant,'/api/incidents/EDR-ABCDEF00-ABC/issue'));
    expect(await issue.json()).toMatchObject({issue:{reference:tenant+'-issue'}});
    const report=await send(signed(tenant,'/api/incidents','maintainer',{scenarioId:'browser'}));
    expect(await report.json()).toMatchObject({service:tenant});
    const events=await send(signed(tenant,'/api/events'));
    const reader=events.body.getReader();
    try {
      const frame=new TextDecoder().decode((await reader.read()).value);
      expect(frame).toContain('"service":"'+tenant+'"');
      expect(frame).not.toContain('badFixtureField');
    }
    finally { await reader.cancel(); }
  }
  expect(calls.filter(c=>c.receivedClientProof)).toHaveLength(0);
  const [north,south]=options.tenants;
  expect((await fetch(north.backend+'/api/ready')).status).toBe(401);
  expect((await fetch(north.backend+'/api/ready',{headers:{'X-EDR-Backend-Token':south.backendToken}})).status).toBe(401);
});

it('requires a fresh proof for the correct issuer, body, verb, route, tenant and role',async()=>{
  const count=calls.length;
  expect((await fetch(gateway.origin+'/tenants/north/api/ready')).status).toBe(401);
  expect((await send(signed('north','/api/ready','viewer',undefined,{issuer:'stage-south'}))).status).toBe(401);
  expect((await send(signed('north','/api/ready','viewer',undefined,{at:Date.now()-120000}))).status).toBe(401);
  const north=signed('north','/api/ready');
  expect((await fetch(north.url.replace('/north/','/south/'),north.init)).status).toBe(401);
  expect((await fetch(north.url.replace('/ready','/dashboard'),north.init)).status).toBe(401);
  expect((await fetch(north.url,{...north.init,method:'POST'})).status).toBe(401);
  const changed=signed('north','/api/run','maintainer',{scenarioId:'calculation'});
  expect((await fetch(changed.url,{...changed.init,body:'{"scenarioId":"different"}'})).status).toBe(401);
  expect((await send(signed('north','/api/incidents','viewer',{scenarioId:'browser'}))).status).toBe(403);
  expect((await send(signed('north','/api/run','maintainer',{scenarioId:'browser',tenant:'south'}))).status).toBe(400);
  expect(calls.length).toBe(count);
  mode='local';
  try {
    expect((await send(signed('north','/api/incidents','maintainer',{scenarioId:'browser'}))).status).toBe(503);
    expect(calls.slice(count).map(c=>c.path)).toEqual(['/api/ready']);
  } finally { mode='validate-only'; }
});

it('records operator identity, rejects a cross-tenant ticket, and keeps replay claims across restart',async()=>{
  const submitted=signed('north','/promotions','maintainer',{ticket:syntheticTicket});
  expect((await send(signed('north','/promotions','viewer',{ticket:syntheticTicket}))).status).toBe(403);
  expect((await send(signed('south','/promotions','maintainer',{ticket:syntheticTicket}))).status).toBe(409);
  const successful=await send(submitted);
  expect(successful.status).toBe(200);
  const requestId=successful.headers.get('x-request-id');
  expect((await send(submitted)).status).toBe(409);
  expect((await send(signed('north','/promotions','maintainer',{ticket:syntheticTicket}))).status).toBe(409);
  await gateway.close(); gateway=await startTenantGateway(options);
  expect((await fetch(gateway.origin+'/tenants/north/promotions',submitted.init)).status).toBe(409);
  expect((await send(signed('north','/promotions','maintainer',{ticket:syntheticTicket}))).status).toBe(409);
  expect(calls.filter(c=>c.path==='release' && c.id==='north')).toHaveLength(1);
  const db=new DatabaseSync(path.join(directory,'tenant-gateway.sqlite'),{readOnly:true});
  try { expect(db.prepare('SELECT * FROM audit WHERE requestId=?').get(requestId)).toMatchObject({
    tenant:'north',issuer:'stage-north',principal:'maintainer',role:'operator',action:'promotion',status:200}); }
  finally { db.close(); }
});

it('rejects reused credentials and shared backend origins at configuration time',async()=>{
  const [north,south]=options.tenants;
  await expect(startTenantGateway({...options,tenants:[north,{...south,backend:north.backend}]})).rejects.toThrow();
  await expect(startTenantGateway({...options,tenants:[north,{...south,principals:north.principals}]})).rejects.toThrow();
  await expect(startTenantGateway({...options,tenants:[north,{...south,backendToken:north.backendToken}]})).rejects.toThrow();
});

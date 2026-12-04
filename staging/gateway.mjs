import http from 'node:http';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';

const identifier = /^[A-Za-z0-9_-]{1,64}$/;
const validSecret = value => typeof value==='string' && /^[A-Za-z0-9_-]{32,256}$/.test(value);
const freshnessMs = 60000;
const digest = value => createHash('sha256').update(value).digest('hex');

/** Use at the service boundary of a staging backend that requires gateway-only access. */
export function acceptBackendRequest(req,expectedToken) {
  const supplied=req.headers['x-edr-backend-token'];
  return validSecret(expectedToken) && validSecret(supplied) &&
    timingSafeEqual(Buffer.from(digest(expectedToken),'hex'),Buffer.from(digest(supplied),'hex'));
}

/** Sign the exact bytes sent. The long-lived tenant credential stays with the caller. */
export function gatewayHeaders({ tenant, issuer, principal, token, method='GET', path, body='',
  nonce=randomBytes(16).toString('hex'), at=Date.now() }) {
  const fields = [tenant, issuer, principal, method, path, digest(body), nonce, String(at)];
  const proof = createHmac('sha256',token).update(JSON.stringify(fields)).digest('hex');
  return {Authorization:'Bearer '+proof,'X-EDR-Issuer':issuer,'X-EDR-Principal':principal,
    'X-EDR-Nonce':nonce,'X-EDR-Issued-At':String(at), ...(body.length ? {'Content-Type':'application/json'} : {})};
}

function routes(method, route) {
  if (method === 'GET' && ['/api/health','/api/ready','/metrics','/api/dashboard','/api/events'].includes(route))
    return {action:route,upstream:route,stream:route==='/api/events'};
  const incident = /^\/api\/incidents\/(EDR-[0-9A-F-]{8,36})(\/issue)?$/.exec(route);
  if (method === 'GET' && incident)
    return {action:incident[2] ? 'issue' : 'incident',upstream:'/api/incidents/'+incident[1],issue:Boolean(incident[2])};
  if (method === 'POST' && ['/api/run','/api/incidents'].includes(route)) return {action:route,upstream:route,write:true};
  if (method === 'POST' && route==='/promotions') return {action:'promotion',promotion:true,write:true};
  return null;
}

function configurations(tenants) {
  const configured=new Map(), origins=new Set(), keys=new Set();
  if (!Array.isArray(tenants) || !tenants.length) throw new Error('Configure staging tenants.');
  for(const {id,issuer,backend,backendToken,principals} of tenants) {
    const url=new URL(backend);
    if (typeof id!=='string' || typeof issuer!=='string' || !identifier.test(id) || !identifier.test(issuer) || configured.has(id) || origins.has(url.origin) ||
        url.protocol!=='http:' || url.hostname!=='127.0.0.1' || !url.port || url.pathname!=='/' || url.search || url.hash ||
        url.username || url.password || !Array.isArray(principals) || !principals.length) throw new Error('Invalid or duplicate local tenant configuration.');
    const identities=new Map();
    if (backendToken!==undefined) {
      if (!validSecret(backendToken) || keys.has(digest(backendToken))) throw new Error('Invalid or reused backend credential.');
      keys.add(digest(backendToken));
    }
    for(const {id:name,role,token} of principals) {
      if (typeof name!=='string' || !identifier.test(name) || identities.has(name) || !['reader','operator'].includes(role) ||
          !validSecret(token) || keys.has(digest(token))) throw new Error('Invalid or reused staging credential.');
      identities.set(name,{id:name,role,token}); keys.add(digest(token));
    }
    configured.set(id,{id,issuer,backend:url.origin,backendToken,identities}); origins.add(url.origin);
  }
  return configured;
}

function send(res,status,body) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(body));
}
async function bytes(stream,limit) {
  const chunks=[];
  let length=0;
  for await (const chunk of stream) {
    length+=chunk.length;
    if (length>limit) throw Object.assign(new Error('Payload limit'),{status:413});
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function streamEvents(source,res,backendToken,signal) {
  const decoder=new TextDecoder();
  let pending='';
  res.flushHeaders();
  for await (const chunk of source) {
    pending+=decoder.decode(chunk,{stream:true});
    let end;
    while ((end=/\r?\n\r?\n/.exec(pending))) {
      const frame=pending.slice(0,end.index);
      pending=pending.slice(end.index+end[0].length);
      if (frame.length>16384) throw new Error('Event size limit');
      if (backendToken && frame.includes(backendToken)) continue;
      if (!res.write(frame+'\n\n')) await once(res,'drain',{signal});
    }
    if (pending.length>16384) throw new Error('Event size limit');
  }
  res.end();
}

/** Local staging API. Give each tenant a distinct backend, data directory and issued credentials. */
export async function startTenantGateway({tenants,directory,port=0,host='127.0.0.1',release}) {
  if (host!=='127.0.0.1' || !Number.isSafeInteger(port) || port<0 || port>65535 || !directory) throw new Error('Configure a loopback staging gateway.');
  const configured=configurations(tenants);
  mkdirSync(directory,{recursive:true});
  const db=new DatabaseSync(path.join(directory,'tenant-gateway.sqlite'));
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS nonces(tenant TEXT, principal TEXT, nonce TEXT, expires INTEGER NOT NULL, PRIMARY KEY(tenant,principal,nonce));
    CREATE INDEX IF NOT EXISTS nonce_expiry ON nonces(expires);
    CREATE TABLE IF NOT EXISTS claims(tenant TEXT, ticket TEXT, requestId TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(tenant,ticket));
    CREATE TABLE IF NOT EXISTS audit(requestId TEXT PRIMARY KEY, at INTEGER NOT NULL, tenant TEXT, issuer TEXT, principal TEXT, role TEXT, action TEXT, status INTEGER);`);
  const streams=new Set(), inFlight=new Set();
  let closing=false;
  async function dispatch(req,res) {
    const requestId=randomUUID();
    res.setHeader('X-Request-Id',requestId);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','no-store');
    if (closing) return send(res,503,{code:'DRAINING',requestId});
    if (req.headers.host!=='127.0.0.1:'+req.socket.localPort || req.headers.origin || req.headers['sec-fetch-site']==='cross-site')
      return send(res,403,{code:'LOCAL_API_ONLY',requestId});
    const parsed=/^\/tenants\/([A-Za-z0-9_-]{1,64})(\/[^?#%]*)$/.exec(req.url);
    const tenant=parsed && configured.get(parsed[1]);
    const api=parsed && routes(req.method,parsed[2]);
    const principal=tenant?.identities.get(req.headers['x-edr-principal']);
    const issuer=req.headers['x-edr-issuer'], nonce=req.headers['x-edr-nonce'], stamp=req.headers['x-edr-issued-at'];
    const proof=/^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '');
    if (!tenant || !principal || !proof || issuer!==tenant.issuer || !/^[0-9a-f]{32}$/.test(nonce) || !/^\d{13}$/.test(stamp) ||
        Math.abs(Date.now()-Number(stamp))>freshnessMs) return send(res,401,{code:'INVALID_PROOF',requestId});
    const body=await bytes(req,16384);
    const expected=gatewayHeaders({tenant:tenant.id,issuer,principal:principal.id,token:principal.token,method:req.method,path:req.url,body,nonce,at:stamp});
    if (Math.abs(Date.now()-Number(stamp))>freshnessMs ||
        !timingSafeEqual(Buffer.from(expected.Authorization),Buffer.from(req.headers.authorization))) return send(res,401,{code:'INVALID_PROOF',requestId});
    if (!api) return send(res,404,{code:'UNKNOWN_ROUTE',requestId});
    db.prepare('DELETE FROM nonces WHERE expires<=?').run(Date.now());
    const used=db.prepare('INSERT OR IGNORE INTO nonces VALUES(?,?,?,?)').run(tenant.id,principal.id,nonce,Number(stamp)+freshnessMs+1);
    if (!used.changes) return send(res,409,{code:'REPLAYED_PROOF',requestId});
    if (api.write) {
      db.prepare('INSERT INTO audit VALUES(?,?,?,?,?,?,?,NULL)').run(requestId,Date.now(),tenant.id,issuer,principal.id,principal.role,api.action);
      res.once('finish',()=>db.prepare('UPDATE audit SET status=? WHERE requestId=?').run(res.statusCode,requestId));
      if (principal.role!=='operator') return send(res,403,{code:'OPERATOR_REQUIRED',requestId});
      if (req.headers['content-type']?.split(';')[0]!=='application/json') return send(res,415,{code:'JSON_REQUIRED',requestId});
      const payload=JSON.parse(body);
      const permitted=api.promotion ? ['ticket'] : api.action==='/api/run' ? ['scenarioId','replay'] : ['scenarioId','sha','error','context','fingerprint','readOnly'];
      if (!payload || typeof payload!=='object' || Array.isArray(payload) || Object.keys(payload).some(key=>!permitted.includes(key)))
        return send(res,400,{code:'INVALID_FIELDS',requestId});
    } else if (body.length) return send(res,400,{code:'UNEXPECTED_BODY',requestId});
    res.setHeader('X-EDR-Tenant',tenant.id);
    const upstreamHeaders=tenant.backendToken ? {'X-EDR-Backend-Token':tenant.backendToken} : {};
    if (api.action==='/api/incidents') {
      const ready=await fetch(tenant.backend+'/api/ready',{redirect:'error',signal:AbortSignal.timeout(2000),headers:upstreamHeaders});
      const data=JSON.parse(await bytes(ready.body,8192));
      if (ready.status!==200 || data.ok!==true || !['report-only','validate-only'].includes(data.releaseMode))
        return send(res,503,{code:'BACKEND_HANDOFF_REQUIRED',requestId});
    }
    if (api.promotion) {
      const payload=JSON.parse(body);
      if (typeof payload.ticket!=='string' || !/^[0-9a-f]{64}$/.test(payload.ticket))
        return send(res,400,{code:'TICKET_REQUIRED',requestId});
      if (typeof release!=='function') return send(res,503,{code:'NO_RELEASE_ADAPTER',requestId});
      const claim=db.prepare('INSERT OR IGNORE INTO claims VALUES(?,?,?,?)').run(tenant.id,payload.ticket,requestId,Date.now());
      if (!claim.changes) return send(res,409,{code:'TICKET_CONSUMED',requestId});
      // The trusted adapter resolves the opaque ticket to its tenant, candidate and frozen evidence.
      let receipt;
      try { receipt=await release({tenant:tenant.id,principal:principal.id,issuer,nonce,ticket:payload.ticket,requestId}); }
      catch { return send(res,502,{code:'RELEASE_REQUIRES_RECONCILIATION',requestId}); }
      if (receipt?.ok!==true) return send(res,409,{code:'RELEASE_NOT_APPROVED',requestId});
      const result={ok:true};
      if (typeof receipt.requestId==='string' && identifier.test(receipt.requestId)) result.requestId=receipt.requestId;
      if (typeof receipt.activeSha==='string' && /^[a-f0-9]{40}$/.test(receipt.activeSha)) result.activeSha=receipt.activeSha;
      return send(res,200,{ok:true,requestId,tenant:tenant.id,receipt:result});
    }
    const abort=new AbortController();
    res.on('close',()=>abort.abort());
    let streamKey;
    if (api.stream) {
      if ([...streams].filter(s=>s.tenant===tenant.id).length>=8) return send(res,503,{code:'STREAM_LIMIT',requestId});
      streamKey={tenant:tenant.id,abort}; streams.add(streamKey);
    }
    const timeout=setTimeout(()=>abort.abort(),10000);
    try {
      const upstream=await fetch(tenant.backend+api.upstream,{method:req.method,redirect:'error',signal:abort.signal,
        headers:api.write ? {...upstreamHeaders,'Content-Type':'application/json'} : upstreamHeaders, ...(api.write ? {body} : {})});
      const upstreamId=upstream.headers.get('x-request-id');
      if (/^[0-9a-f-]{36}$/.test(upstreamId)) res.setHeader('X-EDR-Upstream-Request-Id',upstreamId);
      if (api.stream && upstream.ok) {
        clearTimeout(timeout);
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        await streamEvents(upstream.body,res,tenant.backendToken,abort.signal);
      } else {
        const data=await bytes(upstream.body ?? [],1024*1024);
        if (tenant.backendToken && data.includes(tenant.backendToken)) return send(res,502,{code:'INVALID_BACKEND_RESPONSE',requestId});
        if (api.issue && upstream.ok) {
          const issue=JSON.parse(data)?.incident?.issue;
          return send(res,issue ? 200 : 404,{issue:issue ?? null,requestId});
        }
        const mime=api.upstream==='/metrics' && upstream.ok ? 'text/plain; version=0.0.4; charset=utf-8' : 'application/json';
        res.writeHead(upstream.status,{'Content-Type':mime}); res.end(data);
      }
    } finally { clearTimeout(timeout); if(streamKey) streams.delete(streamKey); }
  }
  const server=http.createServer({requestTimeout:15000,headersTimeout:10000},(req,res)=>{
    const work=dispatch(req,res).catch(e=>{
      if (res.headersSent) { res.destroy(); return; }
      send(res,e.status ?? (e instanceof SyntaxError ? 400 : 502),{code:'REQUEST_FAILED',requestId:res.getHeader('X-Request-Id')});
    });
    inFlight.add(work); work.finally(()=>inFlight.delete(work));
  });
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve)});
  } catch(error) { db.close(); throw error; }
  let stopped;
  function close() {
    if (!stopped) {
      closing=true;
      for(const stream of streams) stream.abort.abort();
      stopped=new Promise(resolve=>server.close(resolve)).then(async()=>{await Promise.allSettled(inFlight);db.close()});
    }
    return stopped;
  }
  return {origin:'http://127.0.0.1:'+server.address().port,close};
}

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRecovery } from '../../packages/core/orchestrator.mjs';
import { GitHubIssues } from '../../packages/core/issues.mjs';
import { formatMetrics, incidentSummary, verifyReplay } from './operations.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const assets = path.join(root, 'dist/console');
function setting(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('Invalid ' + name);
  return value;
}
const port = setting('EDR_PORT', 4173, 0, 65535);
const maxConcurrent = setting('EDR_MAX_CONCURRENT', 2, 1, 32);
const maxQueued = setting('EDR_MAX_QUEUED', 64, 0, 1000);
const maxStreams = setting('EDR_MAX_STREAMS', 64, 1, 512);
const releaseMode = process.env.EDR_RELEASE_MODE ?? 'local';
const issues = process.env.EDR_ISSUES === 'github' ? new GitHubIssues({
  repository: process.env.EDR_GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN
}) : undefined;
const service = await createRecovery({ directory: path.resolve(process.env.EDR_DATA ?? path.join(root, '.edr')),
  slaMs: Number(process.env.EDR_SLA_MS ?? 120000), provider: process.env.EDR_PROVIDER ?? 'offline',
  model: process.env.EDR_MODEL, modelPort: setting('EDR_MODEL_PORT', 11434, 1, 65535),
  issues, maxConcurrent, maxQueued, releaseMode, verifiedFallback: setting('EDR_VERIFIED_FALLBACK', 0, 0, 1) === 1,
  onError(err, context) {
    console.error(JSON.stringify({ level: 'error', event: 'recovery_worker_failed',
      incidentId: /^EDR-[0-9A-F-]{8,36}$/.test(context?.incidentId) ? context.incidentId : undefined,
      category: ['TypeError', 'RangeError'].includes(err?.name) ? err.name : 'Error',
      code: ['ENOENT', 'EACCES', 'EPERM', 'ETIMEDOUT'].includes(err?.code) ? err.code : undefined }));
  } });
const catalog = service.scenarios.map(({ id, name, description, input, operation, readOnly }) => ({ id, name, description, input, operation, readOnly: readOnly === true }));
const byId = new Map(catalog.map(s => [s.id, s]));
const responses = [0, 0, 0, 0, 0, 0];
let dashboardCache, metricsCache;
function historyMetrics() { return metricsCache ??= service.store.operationalMetrics(); }
let closing = false;
function workerStatus() {
  const state = service.status();
  return { ...state, accepting: !closing && state.accepting,
    capacity: state.running < state.limit || state.queued < maxQueued, releaseReady: service.runtime.recoveryReady() };
}
function unavailable(res, code) {
  res.setHeader('Retry-After', '2');
  return json(res, 503, { error: 'Service temporarily unavailable', code, reference: res.getHeader('X-Request-Id') });
}
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new Error('JSON required');
  const chunks = [];
  let length = 0;
  for await (const part of req) {
    length += part.length;
    if (length > 16384) throw Object.assign(new Error('Payload too large'), { code: 'EDR_BODY_LIMIT' });
    chunks.push(part);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error('Invalid request');
  return body;
}
const liveClients = new Set();
function writeEvent(client, text) {
  // A slow subscriber can reconnect and fetch the authoritative snapshot.
  if (!client.destroyed && !client.write(text)) client.destroy();
}
service.events.on('update', data => {
  dashboardCache = undefined;
  metricsCache = undefined;
  const text = 'event: update\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const client of liveClients) writeEvent(client, text);
});
const server = http.createServer({ headersTimeout: 10000, requestTimeout: 15000, keepAliveTimeout: 5000 }, async (req, res) => {
  res.setHeader('X-Request-Id', randomUUID());
  res.on('finish', () => { responses[Math.floor(res.statusCode / 100)]++; });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const localPort = req.socket.localPort;
  const hosts = ['127.0.0.1:' + localPort, 'localhost:' + localPort];
  if (!hosts.includes(req.headers.host) || (req.headers.origin && !hosts.map(h => 'http://' + h).includes(req.headers.origin)) ||
      req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: 'Local clients only' });
  try {
    const route = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'GET' && route === '/api/health') return json(res, 200, { ok: true, sha: service.runtime.activeSha() });
    if (req.method === 'GET' && route === '/api/ready') {
      const workers = workerStatus();
      const sha = service.runtime.activeSha();
      let store = false, consoleBuilt = false;
      try { service.store.get('readiness-probe'); store = true; } catch { /* report unavailable */ }
      try { consoleBuilt = (await stat(path.join(assets, 'index.html'))).isFile(); } catch { /* build pending */ }
      const checks = { store, consoleBuilt, activeRelease: /^[0-9a-f]{40}$/.test(sha) && workers.releaseReady,
        accepting: workers.accepting, capacity: workers.capacity };
      const ok = Object.values(checks).every(Boolean);
      if (!ok) res.setHeader('Retry-After', '2');
      return json(res, ok ? 200 : 503, { ok, sha, checks, workers, releaseMode });
    }
    if (req.method === 'GET' && route === '/metrics') {
      const metrics = formatMetrics(service.status(), historyMetrics(), liveClients.size, responses);
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(metrics);
    }
    if (req.method === 'GET' && route === '/api/dashboard') {
      dashboardCache ??= { incidents: service.store.recent(100).map(incidentSummary), totalIncidents: service.store.count(), metrics: historyMetrics() };
      return json(res, 200, { ...dashboardCache, activeSha: service.runtime.activeSha(),
        scenarios: catalog, workers: workerStatus(), releaseMode, slaMs: service.slaMs });
    }
    if (req.method === 'GET' && route === '/api/events') {
      if (closing || liveClients.size >= maxStreams) return unavailable(res, closing ? 'EDR_DRAINING' : 'EDR_STREAM_LIMIT');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 1000\nevent: update\ndata: {}\n\n');
      liveClients.add(res);
      const heartbeat = setInterval(() => writeEvent(res, ': keepalive\n\n'), 15000);
      res.on('close', () => { liveClients.delete(res); clearInterval(heartbeat); });
      return;
    }
    if (req.method === 'GET' && route.startsWith('/api/incidents/')) {
      const incident = service.store.get(route.slice(15));
      return json(res, incident ? 200 : 404, { incident });
    }
    if (req.method === 'POST' && route === '/api/run') {
      const body = await readBody(req);
      if (closing) return unavailable(res, 'EDR_DRAINING');
      const replay = Object.hasOwn(body, 'replay');
      if (replay && !verifyReplay(service, byId.get(body.scenarioId), body.replay))
        return json(res, 409, { error: 'Replay release could not be confirmed', code: 'EDR_REPLAY_CONFLICT' });
      const result = await service.invoke(body.scenarioId);
      if (replay && result.sha !== body.replay.targetSha)
        return json(res, 409, { error: 'Replay release changed', code: 'EDR_REPLAY_CONFLICT' });
      res.setHeader('X-EDR-Release', result.sha);
      return json(res, 200, result);
    }
    if (req.method === 'POST' && route === '/api/incidents') {
      const body = await readBody(req);
      if (closing) return unavailable(res, 'EDR_DRAINING');
      if (!service.runtime.recoveryReady()) return unavailable(res, 'EDR_RELEASE_PENDING');
      return json(res, 202, { incident: service.report(body) });
    }
    if (req.method !== 'GET' || route.startsWith('/api/')) return json(res, 404, { error: 'Unknown route' });
    const file = path.resolve(assets, '.' + decodeURIComponent(route === '/' ? '/index.html' : route));
    if (!file.startsWith(assets + path.sep) || !(await stat(file)).isFile()) return json(res, 404, { error: 'Unknown asset' });
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(await readFile(file));
  } catch (error) {
    if (['EDR_QUEUE_FULL', 'EDR_DRAINING'].includes(error.code)) return unavailable(res, error.code);
    const status = error.code === 'ENOENT' ? 404 : error.code === 'EDR_BODY_LIMIT' ? 413 : error.code?.startsWith('ERR_SQLITE') ? 503 : 400;
    json(res, status, { error: 'Request could not be completed', reference: res.getHeader('X-Request-Id') });
  }
});
server.on('error', async error => { console.error(error.message); await service.close(); process.exit(1); });
server.listen(port, '127.0.0.1', () => console.log('EDR is running at http://127.0.0.1:' + server.address().port));
async function stop() {
  if (closing) return;
  closing = true;
  try { await service.close(); }
  finally {
    for (const res of liveClients) res.end();
    server.close();
  }
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

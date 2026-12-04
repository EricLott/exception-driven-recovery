import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRecovery } from '../../packages/core/orchestrator.mjs';
import { GitHubIssues } from '../../packages/core/issues.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const assets = path.join(root, 'dist/console');
const port = Number(process.env.EDR_PORT ?? 4173);
const issues = process.env.EDR_ISSUES === 'github' ? new GitHubIssues({
  repository: process.env.EDR_GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN
}) : undefined;
const service = await createRecovery({ directory: path.resolve(process.env.EDR_DATA ?? path.join(root, '.edr')),
  slaMs: Number(process.env.EDR_SLA_MS ?? 120000), provider: process.env.EDR_PROVIDER ?? 'offline', issues,
  onError(err) { console.error('[EDR worker]', err.name, String(err.message).slice(0, 300)); } });
const catalog = service.scenarios.map(({ id, name, description, input, operation }) => ({ id, name, description, input, operation }));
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
    if (length > 16384) throw new Error('Payload too large');
    chunks.push(part);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error('Invalid request');
  return body;
}
const liveClients = new Set();
service.events.on('update', data => {
  for (const client of liveClients) client.write('event: update\ndata: ' + JSON.stringify(data) + '\n\n');
});
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const hosts = ['127.0.0.1:' + port, 'localhost:' + port];
  if (!hosts.includes(req.headers.host) || (req.headers.origin && !hosts.map(h => 'http://' + h).includes(req.headers.origin)) ||
      req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: 'Local clients only' });
  try {
    const route = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'GET' && route === '/api/health') return json(res, 200, { ok: true, sha: service.runtime.activeSha() });
    if (req.method === 'GET' && route === '/api/dashboard') {
      return json(res, 200, { activeSha: service.runtime.activeSha(), incidents: service.store.all(), scenarios: catalog, slaMs: service.slaMs });
    }
    if (req.method === 'GET' && route === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 1000\nevent: update\ndata: {}\n\n');
      liveClients.add(res);
      const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
      res.on('close', () => { liveClients.delete(res); clearInterval(heartbeat); });
      return;
    }
    if (req.method === 'GET' && route.startsWith('/api/incidents/')) {
      const incident = service.store.get(route.slice(15));
      return json(res, incident ? 200 : 404, { incident });
    }
    if (req.method === 'POST' && route === '/api/run') {
      const { scenarioId } = await readBody(req);
      return json(res, 200, await service.invoke(scenarioId));
    }
    if (req.method === 'POST' && route === '/api/incidents') {
      const body = await readBody(req);
      return json(res, 202, { incident: service.report(body) });
    }
    if (req.method !== 'GET' || route.startsWith('/api/')) return json(res, 404, { error: 'Unknown route' });
    const file = path.resolve(assets, '.' + decodeURIComponent(route === '/' ? '/index.html' : route));
    if (!file.startsWith(assets + path.sep) || !(await stat(file)).isFile()) return json(res, 404, { error: 'Unknown asset' });
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(await readFile(file));
  } catch (error) { json(res, error.code === 'ENOENT' ? 404 : 400, { error: 'Request could not be completed' }); }
});
server.on('error', async error => { console.error(error.message); await service.close(); process.exit(1); });
server.listen(port, '127.0.0.1', () => console.log('EDR is running at http://127.0.0.1:' + port));
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  for (const res of liveClients) res.end();
  server.close();
  await service.close();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

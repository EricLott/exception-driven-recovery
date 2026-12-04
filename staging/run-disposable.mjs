import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { parseArgs } from 'node:util';
import { createRecovery } from '../packages/core/orchestrator.mjs';
import { createRuntime } from '../packages/runtime/index.mjs';
import { createDockerStage, openDockerArtifact } from '../packages/runtime/docker-stage.mjs';
import { openReleaseControl, verifyAudit } from './release-control.mjs';
import { openIsolatedAgent } from './isolated-agent.mjs';
import { acceptBackendRequest, gatewayHeaders, startTenantGateway } from './gateway.mjs';
import { openStageApprover } from './approval-client.mjs';
import { startLeaseWorker } from './lease-worker.mjs';

const { values: args } = parseArgs({ options: {
  output: { type: 'string' }, context: { type: 'string', default: process.platform === 'win32' ? 'desktop-linux' : 'default' },
} });
const docker = promisify(execFile);
const { stdout } = await docker('docker', ['--context', args.context, 'image', 'inspect',
  'node:22-bookworm-slim', '--format', '{{.Id}}'], { timeout: 10000, windowsHide: true });
const imageId = stdout.trim();
assert.match(imageId, /^sha256:[a-f0-9]{64}$/);
const parent = path.resolve('.edr-stage');
await mkdir(parent, { recursive: true });
const scratch = await mkdtemp(path.join(parent, 's'));
const input = path.join(scratch, 'app', 'business');
await mkdir(input, { recursive: true });
await writeFile(path.join(input, 'dispatch.ts'), 'export function releasedParcels(row: any): any {\n' +
  '  return row.scanned + row.holds;\n}\n');

const initialCase = { operation: 'releasedParcels', input: { scanned: 29, holds: 0 }, expected: 29 };
const probe = { operation: initialCase.operation, input: { scanned: 21, holds: 4 }, expected: 17 };
const withheld = { operation: initialCase.operation, input: { scanned: 44, holds: 19 }, expected: 25 };
const scenario = { ...probe, id: 'disposable-dispatch', name: 'Dispatch release count',
  path: 'business/dispatch.ts', readOnly: true };
const target = { tenant: 'dispatch-demo', target: 'staging' };
const audit = generateKeyPairSync('ed25519');
const dockerOptions = { context: args.context, imageId };
const opened = [];
let service, control, gateway, approver, readTarget;
const servers = [];
const workers = [];
const candidateReady = Promise.withResolvers();
const releaseConfirmed = Promise.withResolvers();
const evidence = { startedAt: new Date().toISOString(), imageId, environment: 'two isolated containers on one local Docker host' };

function requestApproval(requestId, previous, candidate, artifact) {
  return approver.approve({ ...target, requestId, previous, candidate, artifact, operator: 'dispatch-release-owner',
    expiresAt: Date.now() + 60000 });
}
function resultFor(approval, healthy) {
  return { requestId: approval.requestId, candidate: approval.candidate, artifact: approval.artifact, healthy };
}
async function node(artifact, smoke) {
  const instance = await openDockerArtifact(dockerOptions, artifact, [smoke]);
  opened.push(instance);
  assert.equal(await instance.health(), true);
  return instance;
}
async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  servers.push(server);
  return 'http://127.0.0.1:' + server.address().port;
}
function respond(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
}
try {
  approver = await openStageApprover({ ...target, operator: 'dispatch-release-owner' });
  assert.notEqual(approver.pid, process.pid);
  evidence.approvalProcess = { pid: approver.pid, separateProcess: approver.pid !== process.pid };
  const runtime = await createRuntime({ directory: path.join(scratch, 'dep'), sampleRoot: path.join(scratch, 'app'),
    existingTests: [initialCase], permittedFiles: [scenario.path], stageInstance: createDockerStage(dockerOptions) });
  const agent = await openIsolatedAgent({ directory: scratch, ...dockerOptions });
  const stagedRuntime = {
    ...runtime,
    async confirmDeployment({ candidateSha, scenario: original }) {
      if (!readTarget || control?.current(target.tenant, target.target).revision !== candidateSha) return false;
      const verified = await readTarget('probe');
      return verified.status === 200 && verified.revision === candidateSha && verified.output === original.expected;
    },
    async deploy(...parameters) {
      const internal = await runtime.deploy(...parameters);
      if (!internal.ok) return internal;
      candidateReady.resolve(runtime.activeArtifact());
      // The framework must remain Deploying until the actual request target
      // accepts the release and passes its independently routed replay.
      return releaseConfirmed.promise;
    }
  };
  service = await createRecovery({ directory: scratch, runtime: stagedRuntime, scenarios: [scenario],
    agent: packet => agent.propose(packet) });
  const baseline = runtime.activeArtifact();
  const primary = await node(baseline, initialCase);
  const standby = await node(baseline, initialCase);
  const config = { database: path.join(scratch, 'release.sqlite'),
    authority: { 'dispatch-release-owner': approver.publicKey }, auditKey: audit.privateKey, targets: [{
      tenant: target.tenant, name: target.target, revision: baseline.candidateSha, artifact: baseline.bundleSha256,
      workers: ['primary', 'standby'], operators: ['dispatch-release-owner']
    }] };
  control = openReleaseControl(config);
  const routeInstances = new Map([[baseline.candidateSha, [primary, standby]]]);
  const backendToken = randomBytes(32).toString('hex');
  const otherBackendToken = randomBytes(32).toString('hex');
  const origin = await listen(async (req, res) => {
    if (!acceptBackendRequest(req, backendToken)) { respond(res, 401, { error: 'Backend credential required' }); return; }
    if (req.method === 'GET' && req.url === '/api/ready') {
      respond(res, 200, { ok: true, releaseMode: 'validate-only' });
      return;
    }
    if (req.method !== 'POST' || req.url !== '/api/run') { res.writeHead(404).end(); return; }
    const { revision } = control.current(target.tenant, target.target);
    try {
      let text = '';
      for await (const chunk of req) text += chunk.toString();
      const operation = JSON.parse(text).scenarioId;
      if (!['sample', 'probe'].includes(operation)) { res.writeHead(404).end(); return; }
      let selected;
      for (const worker of routeInstances.get(revision) ?? []) {
        if (await worker.health().catch(() => false)) { selected = worker; break; }
      }
      if (!selected) { respond(res, 503, { revision, error: 'No healthy stage worker' }); return; }
      const output = await selected.invoke(operation === 'sample' ? initialCase : probe);
      respond(res, 200, { revision, output });
    } catch { respond(res, 409, { revision, error: 'Business operation failed' }); }
  });
  const other = await listen((req, res) => {
    if (!acceptBackendRequest(req, otherBackendToken)) { respond(res, 401, { error: 'Backend credential required' }); return; }
    respond(res, 200, { tenant: 'separate-tenant' });
  });
  const operatorToken = randomBytes(32).toString('hex');
  const otherToken = randomBytes(32).toString('hex');
  const issuer = 'dispatch-stage';
  const registered = new Map();
  gateway = await startTenantGateway({ directory: path.join(scratch, 'gw'), tenants: [
    { id: target.tenant, issuer, backend: origin, backendToken,
      principals: [{ id: 'release-operator', role: 'operator', token: operatorToken }] },
    { id: 'separate-tenant', issuer: 'separate-stage', backend: other,
      backendToken: otherBackendToken,
      principals: [{ id: 'separate-operator', role: 'operator', token: otherToken }] },
  ], release({ tenant, principal, ticket }) {
    const pending = registered.get(ticket);
    if (!pending || tenant !== target.tenant || principal !== 'release-operator') return { ok: false };
    control.prepare(pending.lease, pending.approval);
    return { ok: true, requestId: pending.approval.requestId };
  } });
  async function forward(route, value) {
    const body = JSON.stringify(value);
    const headers = gatewayHeaders({ tenant: target.tenant, issuer, principal: 'release-operator', token: operatorToken,
      method: 'POST', path: route, body });
    return fetch(gateway.origin + route, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body, signal: AbortSignal.timeout(10000), redirect: 'error' });
  }
  const read = async operation => {
    const response = await forward('/tenants/' + target.tenant + '/api/run', { scenarioId: operation });
    return { status: response.status, ...(await response.json()) };
  };
  readTarget = read;
  const direct = await fetch(origin + '/api/ready', { signal: AbortSignal.timeout(5000) });
  assert.equal(direct.status, 401);
  evidence.directBackendStatus = direct.status;
  const crossTenant = await forward('/tenants/separate-tenant/api/run', { scenarioId: 'sample' });
  assert.ok(crossTenant.status === 401 || crossTenant.status === 403);
  evidence.crossTenantStatus = crossTenant.status;
  const separateRoute = '/tenants/separate-tenant/api/run';
  const separateBody = JSON.stringify({ scenarioId: 'sample' });
  const separateProof = gatewayHeaders({ path: separateRoute, method: 'POST', tenant: 'separate-tenant',
    issuer: 'separate-stage', principal: 'separate-operator', body: separateBody, token: otherToken });
  const separate = await fetch(gateway.origin + separateRoute, { method: 'POST', body: separateBody,
    headers: { ...separateProof, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000) });
  assert.equal(separate.status, 200);
  assert.deepEqual(await separate.json(), { tenant: 'separate-tenant' });
  evidence.separateTenantStatus = separate.status;
  evidence.baselineRead = await read('sample');
  evidence.fault = await read('probe');
  assert.deepEqual(evidence.baselineRead, { status: 200, revision: baseline.candidateSha, output: 29 });
  assert.equal(evidence.fault.status, 409);

  const observed = await service.invoke(scenario.id);
  assert.equal(observed.ok, false);
  const start = service.report({ ...observed, scenarioId: scenario.id });
  const completed = service.wait(start.id);
  const corrected = await Promise.race([candidateReady.promise, completed.then(incident => {
    throw new Error('No candidate reached staging. ' + (incident.result?.reason ?? incident.state));
  })]);
  assert.equal(service.store.get(start.id).state, 'Deploying');
  assert.notEqual(corrected.candidateSha, baseline.candidateSha);
  const failedApproval = await requestApproval('failed-preview', baseline.candidateSha, corrected.candidateSha, corrected.bundleSha256);
  const primaryWorker = startLeaseWorker({ control: () => control, target, worker: 'primary', ttlMs: 10000 });
  workers.push(primaryWorker);
  const { lease: leaseA } = await primaryWorker.ready;
  assert.throws(() => control.prepare(leaseA, { ...failedApproval, artifact: '0'.repeat(64) }), /approval/);
  control.prepare(leaseA, failedApproval);
  const suspect = await node(corrected, probe);
  suspect.fail();
  evidence.failedHealth = await suspect.health();
  assert.equal(evidence.failedHealth, false);

  // The original worker stops with a pending approval. Stable routing keeps
  // using the previous artifact, which is already running in the standby.
  const standbyWorker = startLeaseWorker({ control: () => control, target, worker: 'standby', ttlMs: 30000, recover: true });
  workers.push(standbyWorker);
  await primaryWorker.stop();
  await primary.close();
  control.close();
  control = openReleaseControl(config);
  const { lease: leaseB, blocked, retained } = await standbyWorker.ready;
  assert.throws(() => control.complete(leaseA, resultFor(failedApproval, true)), /lease/);
  assert.notEqual(primaryWorker.pid, standbyWorker.pid);
  assert.ok(blocked > 0, 'Standby must observe the preceding live lease before takeover.');
  evidence.leases = { primaryWorkerPid: primaryWorker.pid, standbyWorkerPid: standbyWorker.pid,
    oldEpoch: leaseA.epoch, currentEpoch: leaseB.epoch, priorOwnerObserved: blocked > 0, staleWriterRejected: true };
  evidence.retained = retained;
  assert.equal(evidence.retained.revision, baseline.candidateSha);
  assert.equal(evidence.retained.promoted, false);
  evidence.standbyRead = await read('sample');
  assert.deepEqual(evidence.standbyRead, evidence.baselineRead);

  const good = await node(corrected, probe);
  const goodStandby = await node(corrected, probe);
  assert.equal(await good.invoke(withheld), withheld.expected);
  const approval = await requestApproval('verified-release', baseline.candidateSha, corrected.candidateSha, corrected.bundleSha256);
  const ticket = randomBytes(32).toString('hex');
  registered.set(ticket, { lease: leaseB, approval });
  const approvalRoute = '/tenants/' + target.tenant + '/promotions';
  evidence.operatorApprovalStatus = (await forward(approvalRoute, { ticket })).status;
  assert.ok(evidence.operatorApprovalStatus >= 200 && evidence.operatorApprovalStatus < 300);
  evidence.reusedApprovalStatus = (await forward(approvalRoute, { ticket })).status;
  assert.equal(evidence.reusedApprovalStatus, 409);
  routeInstances.set(corrected.candidateSha, [good, goodStandby]);
  evidence.promoted = control.complete(leaseB, resultFor(approval, await good.health()));
  assert.equal(evidence.promoted.promoted, true);
  evidence.replayed = await read('probe');
  assert.deepEqual(evidence.replayed, { status: 200, revision: corrected.candidateSha, output: 17 });
  assert.equal(service.store.get(start.id).state, 'Deploying');
  releaseConfirmed.resolve({ ok: true, staged: true, rolledBack: false, activeSha: corrected.candidateSha,
    previousSha: baseline.candidateSha, reason: 'Signed external staging release verified through the tenant gateway.' });
  const incident = await completed;
  assert.equal(incident.state, 'Recovered');
  evidence.isolation = [standby.evidence(), good.evidence(), goodStandby.evidence()];
  await good.close();
  evidence.recoveredNodeLost = await read('probe');
  assert.deepEqual(evidence.recoveredNodeLost, evidence.replayed);
  evidence.proposalIsolation = agent.evidence;
  const checkpoint = control.checkpoint();
  const events = control.events();
  assert.equal(verifyAudit(events, audit.publicKey, checkpoint), true);
  assert.equal(verifyAudit(events.slice(0, -1), audit.publicKey, checkpoint), false);
  const restoredDatabase = path.join(scratch, 'restored.sqlite');
  control.snapshot(restoredDatabase);
  const restored = openReleaseControl({ ...config, database: restoredDatabase });
  control.close();
  control = restored;
  const restoredRelease = control.current(target.tenant, target.target);
  assert.equal(restoredRelease.revision, corrected.candidateSha);
  assert.equal(verifyAudit(control.events(), audit.publicKey, checkpoint), true);
  assert.deepEqual(await read('probe'), evidence.replayed);
  evidence.onlineLedgerRestore = { revision: restoredRelease.revision, checkpointVerified: true, servedTraffic: true };

  const loadStarted = performance.now();
  const timings = (await Promise.all(Array.from({ length: 4 }, async () => {
    const measurements = [];
    for (let n = 0; n < 20; n++) {
      const start = performance.now();
      const operation = n % 2 ? 'probe' : 'sample';
      const request = await read(operation);
      assert.equal(request.status, 200);
      assert.equal(request.revision, corrected.candidateSha);
      assert.equal(request.output, operation === 'probe' ? probe.expected : initialCase.expected);
      measurements.push(performance.now() - start);
      await delay(25);
    }
    return measurements;
  }))).flat().sort((a, b) => a - b);
  evidence.targetLoad = {
    clients: 4, requests: timings.length, deadlineFailures: 0,
    elapsedMs: Math.round(performance.now() - loadStarted), p95Ms: Math.round(timings[Math.ceil(timings.length * .95) - 1])
  };
  evidence.audit = { events, checkpoint, verificationKey: audit.publicKey.export({ format: 'pem', type: 'spki' }) };
  evidence.incident = { id: incident.id, state: incident.state, phases: incident.phases, checks: incident.result.checks };
  evidence.finishedAt = new Date().toISOString();
  const output = path.resolve(args.output ?? path.join(scratch, 'evidence.json'));
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
  console.log('Verified staged release, signed approval, stale-writer fence, standby routing and actual replay.', output);
} finally {
  releaseConfirmed.resolve({ ok: false, reason: 'The external staging release was not verified.' });
  await gateway?.close();
  await Promise.all(servers.map(server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); })));
  await Promise.allSettled(workers.map(worker => worker.stop()));
  control?.close();
  await Promise.allSettled(opened.map(instance => instance.close()));
  await service?.close();
  await approver?.close();
}

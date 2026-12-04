import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { scenarios as defaults, permittedFiles } from '../../sample/catalog.mjs';
import { createRuntime } from '../runtime/index.mjs';
import { loadSources, createLocalizer, proposeRepair } from '../repair/index.mjs';
import { RecoveryStore } from './memory.mjs';
import { LocalIssues } from './issues.mjs';
import { fingerprint, sanitizeError } from './telemetry.mjs';

const terminal = new Set(['Recovered', 'Escalated', 'Failed']);
const nextState = { Detected: 'Diagnosing', Diagnosing: 'Remediating', Remediating: 'Validating',
  Validating: 'Deploying', Deploying: 'Recovered' };
export function canTransition(from, to) {
  return !terminal.has(from) && Object.hasOwn(nextState, from) &&
    (nextState[from] === to || to === 'Escalated' || to === 'Failed');
}

export async function createRecovery(options) {
  const { directory, slaMs = 120000, mode = 'memory', provider = 'offline', scenarios = defaults,
    issues = new LocalIssues(), localizer = createLocalizer(), agent = proposeRepair,
    maxConcurrent = 2, maxQueued = 64, releaseMode = 'local', verifiedFallback = false } = options;
  if (!Number.isSafeInteger(slaMs) || slaMs < 1 || slaMs > 2147483647) throw new Error('Invalid recovery SLA');
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1 ||
      !Number.isSafeInteger(maxQueued) || maxQueued < 0) throw new Error('Invalid recovery worker limits');
  if (!['local', 'report-only', 'validate-only'].includes(releaseMode)) throw new Error('Invalid recovery release mode');
  if (verifiedFallback && provider !== 'hybrid-reviewed') throw new Error('Verified fallback requires model-reviewed repair');
  const store = new RecoveryStore(directory);
  let runtime;
  try { runtime = options.runtime ?? await createRuntime({ directory: path.join(directory, 'deployment'), scenarios }); }
  catch (error) { store.close(); throw error; }
  const events = new EventEmitter();
  events.setMaxListeners(0);
  const live = new Map();
  const jobs = new Map();
  const pending = [];
  let running = 0;
  let accepting = true;
  let closing;
  const byId = new Map(scenarios.map(s => [s.id, s]));
  const sourceNames = [...new Set([...permittedFiles, ...scenarios.map(s => s.path)])];
  function save(i) { store.save(i); events.emit('update', { id: i.id, state: i.state, userState: i.userState }); }
  function expire(i) {
    if (i.userState !== 'Recovering' || Date.now() < i.deadline) return;
    i.userState = 'SLA Expired';
    i.timeline.push({ at: Date.now(), state: 'SLA Expired', message: 'Session deadline reached. Local repair continues.' });
    save(i);
  }
  // A Detected incident has not started any external work. Resume it. Later
  // phases may have performed irreversible work and need reconciliation.
  const resumable = [];
  for (const i of store.unfinished()) {
    expire(i);
    if (i.state === 'Detected') {
      resumable.push(i);
      continue;
    }
    const scenario = byId.get(i.scenarioId);
    const candidateSha = i.result?.candidateSha;
    let releaseVerified = false;
    if (i.state === 'Deploying' && scenario && candidateSha && candidateSha !== i.sha) {
      try {
        if (runtime.confirmDeployment) {
          // The application host may prepare a shadow version. Only the
          // authoritative target can confirm that its actual traffic moved.
          releaseVerified = await runtime.confirmDeployment({ candidateSha, previousSha: i.sha, scenario }) === true;
        } else if (candidateSha === runtime.activeSha()) {
          await runtime.invoke(scenario);
          releaseVerified = true;
        }
      } catch { /* Keep an unconfirmed release with the operator. */ }
    }
    i.finishedAt = Date.now();
    expire(i);
    i.state = releaseVerified ? 'Recovered' : 'Escalated';
    if (i.userState === 'Recovering') i.userState = i.state;
    if (releaseVerified) i.result.deployment = {
      ok: true, activeSha: candidateSha, previousSha: i.sha, rolledBack: false, reconciled: true
    };
    i.timeline.push({ at: i.finishedAt, state: i.state, message: releaseVerified ?
      'Verified the approved release and original contract after restart.' :
      'Host restarted during repair. Inspect the active release.' });
    save(i);
  }
  async function invoke(scenarioId) {
    const scenario = byId.get(scenarioId);
    if (!scenario) throw new Error('Unknown scenario');
    const sha = runtime.activeSha();
    try { return { ok: true, value: await runtime.invoke(scenario), sha }; }
    catch (err) {
      const error = sanitizeError(err, sourceNames);
      store.recordObservation(sha, scenarioId, error);
      return { ok: false, error, sha };
    }
  }
  async function run(i, scenario) {
    let attempt;
    const issueTasks = [];
    let issueQueue = Promise.resolve();
    function issueTask(fn) {
      issueQueue = issueQueue.then(fn).catch(() => {
        i.issueError = 'Issue provider unavailable. The local audit is retained.';
      }).then(() => save(i));
      issueTasks.push(issueQueue);
    }
    function change(state, message) {
      if (!canTransition(i.state, state)) throw new Error('Invalid lifecycle transition');
      expire(i);
      i.state = state;
      if (terminal.has(state)) {
        i.finishedAt = Date.now();
        if (i.userState === 'Recovering') i.userState = state;
      }
      const event = { at: Date.now(), state, message };
      i.timeline.push(event);
      save(i);
      issueTask(async () => { if (i.issue) i.issue = await issues.update(i.issue, event); });
    }
    async function timed(field, fn) {
      const start = performance.now();
      try { return await fn(); } finally { i.phases[field] = (i.phases[field] ?? 0) + Math.round(performance.now() - start); }
    }
    try {
      issueTask(async () => { i.issue = await issues.create(i); });
      change('Diagnosing', 'Locate the fault in the deployed source version.');
      if (releaseMode === 'report-only') {
        change('Escalated', 'Incident reported for manual review. Repair execution is disabled.');
        return;
      }
      if (!scenario) { change('Escalated', 'No trusted reproduction is registered for this exception.'); return; }
      attempt = await runtime.begin(i.sha);
      const sources = await loadSources(attempt.path);
      const { operation, input, expected } = scenario;
      const memory = mode === 'memory' ? store.recall(operation) : [];
      const context = await timed('localizationMs', () => localizer.diagnose({ sha: i.sha, sources, mode, memory,
        contractIntent: scenario.contractIntent,
        incident: { operation, input, expected, name: i.error.name, message: i.error.message, stack: i.error.stack } }));
      i.result.ranked = context.ranked.map(({ path, symbol, score, kind, startLine, endLine }) => ({ path, symbol, score, kind, startLine, endLine }));
      i.result.memoriesRetrieved = memory.length;
      change('Remediating', 'Generate a source correction and a regression case.');
      const primary = await timed('agentMs', async () => {
        if (scenario.control === 'slow') await delay(options.slowMs ?? slaMs + 200);
        return agent(context, { provider, model: options.model, modelPort: options.modelPort });
      });
      let proposal = primary;
      let validation;
      async function fallback(reason) {
        const replacement = await timed('agentMs', () => agent(context, { provider: 'offline' }));
        i.result.primaryCandidate = { repairSource: primary.repairSource ?? null, decisionSource: primary.decisionSource ?? null,
          selection: primary.selection ?? null, reason, checks: validation?.checks ?? [] };
        i.timeline.push({ at: Date.now(), state: i.state, message: 'Try the bounded fallback under the same release policy.' });
        save(i);
        return { ...replacement, provider: primary.provider, usage: primary.usage,
          model: primary.model, modelProtocol: primary.modelProtocol, modelAttempts: primary.modelAttempts,
          fallbackReason: reason, decisionSource: 'offline' };
      }
      if (verifiedFallback && !proposal.edits?.length) proposal = await fallback('Model review supplied no eligible candidate.');
      if (proposal.edits?.length) {
        change('Validating', 'Reproduce the incident, apply the patch, test and build.');
        validation = await timed('validationMs', () => runtime.validate(attempt, scenario, proposal, context));
        if (verifiedFallback && proposal === primary && validation.decision === 'Failed' &&
          validation.checks?.some(check => ['Regression green', 'Existing tests'].includes(check.name) && !check.passed)) {
          const alternate = await fallback('The reviewed candidate failed an independent regression check.');
          if (alternate.edits?.length) {
            await runtime.release(attempt);
            attempt = await runtime.begin(i.sha);
            proposal = alternate;
            validation = await timed('validationMs', () => runtime.validate(attempt, scenario, proposal, context));
          }
        }
      }
      Object.assign(i.result, { provider: proposal.provider, rootCause: proposal.rootCause, agentConfidence: proposal.confidence,
        usage: proposal.usage, agentEvidence: proposal.evidence, agentRisk: proposal.risk,
        model: proposal.model ?? null, memoriesProvided: proposal.memoriesProvided ?? context.memory?.length ?? 0,
        memoryUsed: proposal.memoryHit ?? null, memoryMatchIncidentId: proposal.memoryMatchIncidentId ?? null,
        searchAttempts: proposal.attempts ?? null, repairSource: proposal.repairSource ?? null,
        modelAttempts: proposal.modelAttempts ?? null, replayAttempts: proposal.replayAttempts ?? null,
        fallbackReason: proposal.fallbackReason ?? null, regressionSource: proposal.regressionSource ?? null,
        modelProtocol: proposal.modelProtocol ?? null, decisionSource: proposal.decisionSource ?? null,
        selection: proposal.selection ?? null });
      if (!proposal.edits?.length) { change('Escalated', 'No admissible source correction was proposed.'); return; }
      Object.assign(i.result, { confidence: validation.confidence, risk: validation.risk, checks: validation.checks,
        diff: validation.diff, patchSize: validation.patchSize, reason: validation.reason, regression: proposal.regression });
      if (!validation.ok || validation.decision !== 'Deploy') {
        change(validation.decision === 'Escalated' ? 'Escalated' : 'Failed', validation.reason || 'Validation rejected the correction.'); return;
      }
      i.result.candidateSha = validation.candidateSha ?? null;
      if (releaseMode === 'validate-only') {
        change('Escalated', 'Candidate validated. The service owner controls deployment.');
        return;
      }
      change('Deploying', 'Start staging, check health and promote the validated version.');
      const deployment = await timed('deploymentMs', () => runtime.deploy(attempt, scenario, validation, { failHealth: scenario.control === 'rollback' }));
      i.result.deployment = deployment;
      if (!deployment.ok) { change('Failed', deployment.reason || 'Local deployment failed.'); return; }
      store.remember(i.id, operation, { incidentId: i.id, sha: i.sha, operation, rootCause: proposal.rootCause,
        edits: proposal.edits.map(({ path, content }) => ({ path, before: sources[path], content })) });
      change('Recovered', 'Corrected release passed health checks and is active.');
    } catch (error) {
      if (!terminal.has(i.state)) {
        // Only allow bounded service diagnostics into the audit. Agent output is never executed here.
        const code = ['ENOENT', 'EACCES', 'EPERM', 'ETIMEDOUT'].includes(error?.code) ? ' (' + error.code + ')' : '';
        change('Failed', 'Local recovery worker could not finish' + code + '.');
        options.onError?.(error, { incidentId: i.id });
      }
    } finally {
      try { if (attempt) await runtime.release(attempt); }
      catch (error) {
        i.cleanupError = 'The local worktree could not be released. Inspect the runtime directory.';
        save(i);
        options.onError?.(error, { incidentId: i.id });
      }
      finally { await Promise.all(issueTasks); }
    }
  }
  function pump() {
    while (running < maxConcurrent && pending.length) {
      const work = pending.shift();
      running++;
      Promise.resolve().then(() => run(work.incident, work.scenario))
        .catch(work.reject).finally(() => {
          clearTimeout(work.timer);
          live.delete(work.incident.id);
          jobs.delete(work.incident.id);
          running--;
          work.resolve();
          pump();
        });
    }
  }
  function enqueue(incident, scenario) {
    const timer = setTimeout(() => expire(incident), Math.max(0, incident.deadline - Date.now()));
    const next = Promise.withResolvers();
    // Public callers may read the incident without waiting on the worker.
    void next.promise.catch(() => {});
    jobs.set(incident.id, next.promise);
    pending.push({ incident, scenario, timer, resolve: next.resolve, reject: next.reject });
    pump();
  }
  for (const incident of resumable) {
    live.set(incident.id, incident);
    enqueue(incident, byId.get(incident.scenarioId));
  }
  function report({ scenarioId, sha, error, context }) {
    if (!accepting) throw Object.assign(new Error('The recovery service is draining.'), { code: 'EDR_DRAINING' });
    const scenario = byId.get(scenarioId);
    const seen = scenario ? store.observation(sha, scenarioId, Date.now() - Math.max(slaMs, 15 * 60000)) : null;
    if (scenario && !seen) throw new Error('No observed failure for that source version');
    if (!scenario && sha !== runtime.activeSha()) throw new Error('Unknown deployed version');
    const safe = seen ?? sanitizeError(error, sourceNames);
    const key = fingerprint(sha, scenario?.operation ?? 'browser', safe);
    const old = store.byFingerprint(key);
    if (old) {
      const i = live.get(old.id) ?? old;
      i.occurrences++;
      save(i);
      return i;
    }
    if (running >= maxConcurrent && pending.length >= maxQueued)
      throw Object.assign(new Error('The recovery queue is full.'), { code: 'EDR_QUEUE_FULL' });
    const now = Date.now();
    const i = { id: 'EDR-' + randomUUID().slice(0, 12).toUpperCase(), scenarioId: scenario?.id ?? 'browser',
      fingerprint: key, sha, state: 'Detected', userState: 'Recovering', createdAt: now, deadline: now + slaMs,
      finishedAt: null, occurrences: 1, error: safe, issue: null,
      context: { runtime: 'node ' + process.versions.node,
        surface: ['business-app','browser'].includes(context?.surface) ? context.surface : 'application',
        language: /^[a-z]{2}(?:-[A-Z]{2})?$/.test(String(context?.language)) ? context.language : null,
        online: typeof context?.online === 'boolean' ? context.online : null,
        operation: scenario?.operation ?? null }, phases: {}, result: {}, timeline: [{ at: now, state: 'Detected', message: 'Application exception captured.' }] };
    live.set(i.id, i);
    save(i);
    enqueue(i, scenario);
    return i;
  }
  return { runtime, store, events, invoke, report, slaMs, scenarios, releaseMode,
    status() { return { accepting, queued: pending.length, running, limit: maxConcurrent }; },
    async wait(id) { await jobs.get(id); return store.get(id); },
    close() {
      if (!closing) {
        accepting = false;
        closing = Promise.allSettled([...jobs.values()]).then(async () => {
          try { await runtime.close?.(); } finally { store.close(); }
        });
      }
      return closing;
    } };
}

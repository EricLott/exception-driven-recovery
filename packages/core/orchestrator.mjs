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
    issues = new LocalIssues(), localizer = createLocalizer(), agent = proposeRepair } = options;
  if (!Number.isSafeInteger(slaMs) || slaMs < 1) throw new Error('Invalid recovery SLA');
  const store = new RecoveryStore(directory);
  let runtime;
  try { runtime = options.runtime ?? await createRuntime({ directory: path.join(directory, 'deployment'), scenarios }); }
  catch (error) { store.close(); throw error; }
  const events = new EventEmitter();
  events.setMaxListeners(0);
  const live = new Map();
  const jobs = new Map();
  const observations = new Map();
  const byId = new Map(scenarios.map(s => [s.id, s]));
  const sourceNames = [...new Set([...permittedFiles, ...scenarios.map(s => s.path)])];
  function save(i) { store.save(i); events.emit('update', { id: i.id, state: i.state, userState: i.userState }); }
  function expire(i) {
    if (i.userState !== 'Recovering' || Date.now() < i.deadline) return;
    i.userState = 'SLA Expired';
    i.timeline.push({ at: Date.now(), state: 'SLA Expired', message: 'Session deadline reached. Local repair continues.' });
    save(i);
  }
  // The SQLite owner lock excludes other live hosts before crash reconciliation.
  for (const i of store.all().filter(i => !terminal.has(i.state))) {
    expire(i);
    i.finishedAt = Date.now();
    i.state = 'Escalated';
    if (i.userState === 'Recovering') i.userState = 'Escalated';
    i.timeline.push({ at: i.finishedAt, state: i.state, message: 'Host restarted during repair. Inspect the active release.' });
    save(i);
  }
  async function invoke(scenarioId) {
    const scenario = byId.get(scenarioId);
    if (!scenario) throw new Error('Unknown scenario');
    const sha = runtime.activeSha();
    try { return { ok: true, value: await runtime.invoke(scenario), sha }; }
    catch (err) {
      const error = sanitizeError(err, sourceNames);
      observations.set(sha + '/' + scenarioId, error);
      if (observations.size > 1000) observations.delete(observations.keys().next().value);
      return { ok: false, error, sha };
    }
  }
  async function run(i, scenario) {
    let attempt;
    const timer = setTimeout(() => expire(i), Math.max(0, i.deadline - Date.now()));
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
      try { return await fn(); } finally { i.phases[field] = Math.round(performance.now() - start); }
    }
    try {
      issueTask(async () => { i.issue = await issues.create(i); });
      change('Diagnosing', 'Locate the fault in the deployed source version.');
      if (!scenario) { change('Escalated', 'No trusted reproduction is registered for this exception.'); return; }
      attempt = await runtime.begin(i.sha);
      const sources = await loadSources(attempt.path);
      const { operation, input, expected } = scenario;
      const memory = mode === 'memory' ? store.recall(operation) : [];
      const context = await timed('localizationMs', () => localizer.diagnose({ sha: i.sha, sources, mode, memory,
        incident: { operation, input, expected, name: i.error.name, message: i.error.message, stack: i.error.stack } }));
      i.result.ranked = context.ranked.map(({ path, symbol, score, kind, startLine, endLine }) => ({ path, symbol, score, kind, startLine, endLine }));
      i.result.memoriesRetrieved = memory.length;
      change('Remediating', 'Generate a source correction and a regression case.');
      const proposal = await timed('agentMs', async () => {
        if (scenario.control === 'slow') await delay(options.slowMs ?? slaMs + 200);
        return agent(context, { provider });
      });
      Object.assign(i.result, { provider: proposal.provider, rootCause: proposal.rootCause, agentConfidence: proposal.confidence,
        usage: proposal.usage, agentEvidence: proposal.evidence, agentRisk: proposal.risk,
        model: proposal.model ?? null, memoriesProvided: proposal.memoriesProvided ?? context.memory?.length ?? 0,
        memoryUsed: proposal.memoryHit ?? null, memoryMatchIncidentId: proposal.memoryMatchIncidentId ?? null,
        searchAttempts: proposal.attempts ?? null });
      if (!proposal.edits?.length) { change('Escalated', 'No admissible source correction was proposed.'); return; }
      change('Validating', 'Reproduce the incident, apply the patch, test and build.');
      const validation = await timed('validationMs', () => runtime.validate(attempt, scenario, proposal, context));
      Object.assign(i.result, { confidence: validation.confidence, risk: validation.risk, checks: validation.checks,
        diff: validation.diff, patchSize: validation.patchSize, reason: validation.reason, regression: proposal.regression });
      if (!validation.ok || validation.decision !== 'Deploy') {
        change(validation.decision === 'Escalated' ? 'Escalated' : 'Failed', validation.reason || 'Validation rejected the correction.'); return;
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
        if (options.onError) options.onError(error);
      }
    } finally {
      clearTimeout(timer);
      try { if (attempt) await runtime.release(attempt); }
      catch (error) {
        i.cleanupError = 'The local worktree could not be released. Inspect the runtime directory.';
        save(i);
        options.onError?.(error);
      }
      finally { await Promise.all(issueTasks); live.delete(i.id); jobs.delete(i.id); }
    }
  }
  function report({ scenarioId, sha, error, context }) {
    const scenario = byId.get(scenarioId);
    const seen = observations.get(sha + '/' + scenarioId);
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
    jobs.set(i.id, Promise.resolve().then(() => run(i, scenario)));
    return i;
  }
  return { runtime, store, events, invoke, report, slaMs, scenarios,
    async wait(id) { await jobs.get(id); return store.get(id); },
    async close() { await Promise.allSettled([...jobs.values()]); try { await runtime.close?.(); } finally { store.close(); } } };
}

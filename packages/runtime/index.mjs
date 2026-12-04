import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, writeFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { loadSources, validateSources } from '../repair/language.mjs';
import * as catalog from '../../sample/catalog.mjs';
import { compile, loadBuild } from './build.mjs';
import { assessEvidence, screenProposal } from './policy.mjs';
import { stage } from './staging.mjs';
import { git, verifyTree, refTransaction } from './git.mjs';
import { ownDirectory, verifiedBundle, releaseArtifact } from './releases.mjs';

const defaultSample = fileURLToPath(new URL('../../sample/application/', import.meta.url));
const activeRef = 'refs/edr/active', pendingRef = 'refs/edr/rollback';
const hash = (v) => createHash('sha256').update(v).digest('hex');
const shaPattern = /^[0-9a-f]{40}$/;
const exists = (p) => access(p).then(() => true, () => false);
const publicCase = ({ operation, input, expected }) => ({ operation, input, expected });
const message = (e) => String(e?.message ?? e).slice(0, 400);

async function writeRelative(root, name, contents) {
  const file = path.join(root, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, contents, 'utf8');
}

async function savedRegressions(directory) {
  const folder = path.join(directory, '.edr-tests');
  if (!(await exists(folder))) return {};
  if ((await lstat(folder)).isSymbolicLink()) throw new Error('Invalid saved regression directory.');
  const names = await readdir(folder);
  return Object.fromEntries(await Promise.all(names.map(async (name) => {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) throw new Error('Invalid saved regression name.');
    const file = path.join(folder, name);
    if (!(await lstat(file)).isFile()) throw new Error('Invalid saved regression type.');
    const contents = await readFile(file, 'utf8');
    if (hash(contents) + '.json' !== name) throw new Error('Invalid saved regression contents.');
    return ['.edr-tests/' + name, contents];
  })));
}

async function inspectSources(directory) {
  const sources = await loadSources(directory);
  for (const name of Object.keys(sources)) {
    if (!/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.ts$/.test(name)) throw new Error('Invalid source path.');
    let current = directory;
    for (const component of name.split('/')) {
      current = path.join(current, component);
      if ((await lstat(current)).isSymbolicLink()) throw new Error('Symbolic links cannot be deployed.');
    }
  }
  return sources;
}

export async function createRuntime(options) {
  const directory = path.resolve(options.directory);
  await mkdir(directory, { recursive: true });
  const unlock = ownDirectory(directory);
  try {
    const engine = await initialize(options);
    const pending = new Set();
    let closed;
    function guard() { if (closed) throw new Error('The release runtime is closed.'); }
    function track(fn) {
      return (...args) => {
        guard();
        const operation = Promise.resolve().then(() => fn(...args));
        pending.add(operation);
        operation.then(() => pending.delete(operation), () => pending.delete(operation));
        return operation;
      };
    }
    return Object.freeze({
      baselineSha: engine.baselineSha, activeSha() { guard(); return engine.activeSha(); },
      activeArtifact() { guard(); return engine.activeArtifact(); },
      recoveryReady: () => !closed && engine.recoveryReady(),
      invoke(test) { guard(); return engine.invoke(test); },
      begin: track(engine.begin), release: track(engine.release),
      validate: track(engine.validate), deploy: track(engine.deploy),
      close() {
        closed ??= Promise.allSettled([...pending]).then(unlock);
        return closed;
      },
    });
  } catch (error) {
    unlock();
    throw error;
  }
}

async function initialize({
  directory, sampleRoot = defaultSample, existingTests = catalog.existingTests,
  permittedFiles = catalog.permittedFiles, validateCandidate, approveCandidate, stageInstance = stage,
}) {
  const data = path.resolve(directory), seed = path.join(data, 'repository');
  const buildsDirectory = path.join(data, 'releases');
  const permit = new Set(permittedFiles);
  await mkdir(seed, { recursive: true });
  if (!(await lstat(seed)).isDirectory()) throw new Error('Invalid release repository directory.');
  if (!(await exists(path.join(seed, '.git')))) {
    if ((await readdir(seed)).length) throw new Error('A new deployment repository must be empty.');
    const sources = await inspectSources(sampleRoot);
    compile(sources);
    for (const [name, source] of Object.entries(sources)) await writeRelative(seed, name, source);
    await git(seed, 'init', '--quiet', '--initial-branch=baseline');
    await git(seed, 'add', '--', '.');
    await git(seed, 'commit', '--quiet', '-m', 'Application baseline');
  }
  if (!(await lstat(path.join(seed, '.git'))).isDirectory()) throw new Error('Invalid release repository metadata.');
  const baselineSha = await git(seed, 'rev-parse', 'refs/heads/baseline');
  const getRef = (ref) => git(seed, 'for-each-ref', '--format=%(objectname)', ref);
  const selected = await getRef(activeRef), pending = await getRef(pendingRef);
  if (pending && (!selected || (selected !== pending && await git(seed, 'rev-parse', selected + '^') !== pending)))
    throw new Error('Rollback journal does not match the promoted release. Manual review is required.');
  let active = pending || selected || baselineSha;
  const worktrees = path.join(data, 'w');
  await mkdir(worktrees, { recursive: true });
  if (!(await lstat(worktrees)).isDirectory()) throw new Error('Invalid worktree directory.');
  // Only the owner can reach startup. Remove abandoned runtime-generated worktrees
  // registered by Git and located directly inside this release's worktree directory.
  const listing = await git(seed, 'worktree', 'list', '--porcelain', '-z');
  for (const entry of listing.split('\0').filter(e => e.startsWith('worktree '))) {
    const location = path.resolve(entry.slice('worktree '.length));
    const relative = path.relative(worktrees, location);
    if (/^r[a-zA-Z0-9]{6}$/.test(relative)) await git(seed, 'worktree', 'remove', '--force', location);
  }
  const attempts = new WeakMap();
  const accepted = new WeakMap();
  let recoveryPending = false;
  async function begin(sha = active) {
    if (recoveryPending) throw new Error('The pending rollback requires restart and verification.');
    if (!shaPattern.test(sha)) throw new Error('Invalid deployed revision.');
    // mkdtemp reserves an empty, unique directory. Short paths also fit Git for Windows.
    const location = await mkdtemp(path.join(worktrees, 'r'));
    await git(seed, 'worktree', 'add', '--quiet', '--detach', location, sha);
    const attempt = Object.freeze({ path: location, sha });
    attempts.set(attempt, { phase: 'open' });
    return attempt;
  }
  async function release(attempt) {
    const record = attempts.get(attempt);
    if (!record) return;
    if (record.phase === 'validating') throw new Error('Cannot release a worktree during validation.');
    record.removal ??= git(seed, 'worktree', 'remove', '--force', attempt.path)
      .then(() => { attempts.delete(attempt); })
      .catch(error => { delete record.removal; throw error; });
    await record.removal;
  }
  async function healthyRelease(revision, install = false) {
    const initial = revision === baselineSha ? null : await begin(revision);
    try {
      const sources = await inspectSources(initial?.path ?? seed);
      const tests = await savedRegressions(initial?.path ?? seed);
      await verifyTree(seed, revision, { ...sources, ...tests });
      const built = await verifiedBundle(buildsDirectory, revision, compile(sources), install);
      const app = loadBuild(built, sources);
      for (const test of existingTests) app(test);
      for (const test of Object.values(tests)) app(JSON.parse(test));
      const parent = revision === baselineSha ? null : await git(seed, 'rev-parse', revision + '^');
      return { app, artifact: releaseArtifact(revision, parent, sources, built) };
    } finally {
      if (initial) await release(initial);
    }
  }
  let current = await healthyRelease(active, !selected);
  if (!selected) await refTransaction(seed, ['create ' + activeRef + ' ' + active]);
  if (pending) await refTransaction(seed, [
    'update ' + activeRef + ' ' + pending + ' ' + selected,
    'delete ' + pendingRef + ' ' + pending,
  ]);
  async function validate(attempt, scenario, proposal, diagnostic) {
    const record = attempts.get(attempt);
    if (record?.phase !== 'open' || record.removal) throw new Error('An open isolated worktree is required.');
    record.phase = 'validating';
    const checks = [];
    let diff = '', patchSize = { files: 0, added: 0, removed: 0, lines: 0 }, confidence = 0;
    function check(name, fn) {
      const start = performance.now();
      try {
        const result = fn();
        checks.push({ name, passed: true, detail: result ?? 'Passed', ms: Math.round(performance.now() - start) });
      } catch (error) {
        checks.push({ name, passed: false, detail: message(error), ms: Math.round(performance.now() - start) });
        throw error;
      }
    }
    function expectedFailure(app, fixture, observedStack) {
      try { app(fixture); } catch (error) {
        if (observedStack) {
          const frame = /(?:[\w-]+\/)+[\w-]+\.ts:\d+(?::\d+)?/g;
          const expectedFrames = observedStack.match(frame) ?? [];
          const actualFrames = String(error.stack).match(frame) ?? [];
          if (observedStack.split(/[:\n]/, 1)[0] !== error.name ||
              !expectedFrames.length || !isDeepStrictEqual(expectedFrames, actualFrames.slice(0, expectedFrames.length)))
            throw new Error('The reproduced exception differs from the observed source frames.');
        }
        return message(error);
      }
      throw new Error('The original version passed this case.');
    }
    let decision = 'Failed';
    try {
      proposal = structuredClone(proposal);
      if (await git(attempt.path, 'status', '--porcelain')) throw new Error('The worktree must start clean.');
      const sources = await inspectSources(attempt.path);
      const storedTests = await savedRegressions(attempt.path);
      await verifyTree(attempt.path, attempt.sha, { ...sources, ...storedTests });
      const baseline = loadBuild(compile(sources), sources);
      check('Original failure', () => expectedFailure(baseline, scenario, diagnostic?.incident?.stack));
      decision = 'Escalated';
      check('File policy', () => { screenProposal(proposal, scenario, sources, permit); });
      const proposedSources = { ...sources };
      for (const edit of proposal.edits) proposedSources[edit.path] = edit.content;
      check('Source grammar', () => { validateSources(proposedSources); });
      decision = 'Failed';
      const regression = publicCase(proposal.regression);
      check('Regression red', () => expectedFailure(baseline, regression));
      for (const edit of proposal.edits) await writeRelative(attempt.path, edit.path, edit.content);
      const names = proposal.edits.map((edit) => edit.path);
      diff = await git(attempt.path, 'diff', '--no-ext-diff', '--', ...names);
      const stat = await git(attempt.path, 'diff', '--numstat', '--', ...names);
      const counts = stat.split('\n').map((line) => line.split('\t').slice(0, 2).map(Number));
      patchSize = { files: names.length, added: 0, removed: 0, lines: 0 };
      for (const [added, removed] of counts) { patchSize.added += added; patchSize.removed += removed; }
      patchSize.lines = patchSize.added + patchSize.removed;
      let build, candidate;
      check('TypeScript build', () => {
        build = compile(proposedSources);
        candidate = loadBuild(build, proposedSources);
        return build.files + ' TypeScript modules compiled';
      });
      check('Regression green', () => { candidate(regression); });
      const suite = [...existingTests, ...Object.values(storedTests).map((test) => JSON.parse(test))];
      check('Existing tests', () => {
        if (!suite.length) throw new Error('No independent tests are configured.');
        for (const test of suite) {
          try { candidate(test); } catch { throw new Error('Existing test failed for ' + test.operation + '.'); }
        }
        return suite.length + ' cases passed';
      });
      if (validateCandidate) check('Application validation', () => {
        if (validateCandidate({ runCase: candidate, sha: attempt.sha }) !== true)
          throw new Error('The application validator rejected the candidate.');
      });
      decision = 'Escalated';
      const evidence = assessEvidence(checks, diagnostic, names, patchSize);
      confidence = evidence.confidence;
      check('Confidence policy', () => {
        if (!evidence.limited) throw new Error('The proposed change is too large for autonomous deployment.');
        if (confidence <= 0.90) throw new Error('Evidence score ' + confidence + ' does not exceed 0.90.');
        return 'Evidence score ' + confidence + ' verified independently of the proposal';
      });
      if (approveCandidate) check('Application policy', () => {
        if (approveCandidate({ files: [...names], patchSize: { ...patchSize }, confidence, sha: attempt.sha }) !== true)
          throw new Error('The application deployment policy requires review.');
      });
      const testData = JSON.stringify(regression, null, 2) + '\n';
      const testFile = '.edr-tests/' + hash(testData) + '.json';
      await writeRelative(attempt.path, testFile, testData);
      await git(attempt.path, 'add', '--', ...names, testFile);
      await git(attempt.path, 'commit', '--quiet', '-m', 'Repair ' + scenario.operation);
      const sha = await git(attempt.path, 'rev-parse', 'HEAD');
      if (await git(attempt.path, 'rev-parse', sha + '^') !== attempt.sha) throw new Error('Candidate has an unexpected parent revision.');
      await verifyTree(attempt.path, sha, { ...proposedSources, ...storedTests, [testFile]: testData });
      const result = { ok: true, decision: 'Deploy', checks, confidence, risk: 'low', diff, patchSize,
        reason: 'The candidate passed all deployment gates.', candidateSha: sha };
      accepted.set(result, { attempt, sha, build, sources: proposedSources, regression });
      return result;
    } catch (error) {
      return { ok: false, decision, confidence, risk: decision === 'Escalated' ? 'high' : 'elevated', checks, diff, patchSize, reason: message(error) };
    } finally {
      record.phase = 'finished';
    }
  }
  let queue = Promise.resolve();
  async function promote(attempt, result, failHealth) {
    const candidate = accepted.get(result);
    if (!candidate || candidate.attempt !== attempt || !attempts.has(attempt)) throw new Error('A validated candidate is required.');
    accepted.delete(result);
    const previous = await git(seed, 'rev-parse', activeRef);
    if (previous !== attempt.sha) return { ok: false, rolledBack: false, activeSha: active, reason: 'The active version changed before promotion.' };
    const built = await verifiedBundle(buildsDirectory, candidate.sha, candidate.build, true);
    const app = loadBuild(built, candidate.sources);
    const artifact = releaseArtifact(candidate.sha, previous, candidate.sources, built);
    const instance = await stageInstance(app, [candidate.regression, ...existingTests.slice(0, 1)], artifact);
    let promoted = false, outcome;
    try {
      if (await instance.health() !== true) throw new Error('Staging health check failed.');
      await refTransaction(seed, ['create ' + pendingRef + ' ' + previous,
        'update ' + activeRef + ' ' + candidate.sha + ' ' + previous]);
      promoted = true;
      if (failHealth) instance.fail();
      if (await instance.health() !== true) throw new Error('Post-promotion health check failed.');
      await verifiedBundle(buildsDirectory, candidate.sha, candidate.build);
      await refTransaction(seed, ['verify ' + activeRef + ' ' + candidate.sha, 'delete ' + pendingRef + ' ' + previous]);
      current = { app, artifact };
      active = candidate.sha;
      outcome = { ok: true, activeSha: active, previousSha: previous, staged: true, rolledBack: false, reason: 'Staging and post-promotion health checks passed.' };
    } catch (error) {
      if (promoted) {
        // Keep the journal if the previous release cannot be verified. Startup retries recovery.
        try {
          const restored = await healthyRelease(previous);
          await refTransaction(seed, ['update ' + activeRef + ' ' + previous + ' ' + candidate.sha,
            'delete ' + pendingRef + ' ' + previous]);
          current = restored;
        } catch (restoreError) {
          recoveryPending = true;
          outcome = { ok: false, activeSha: active, previousSha: previous, staged: true, rolledBack: false,
            rollbackVerified: false, recoveryPending: true, reason: 'Rollback needs review. ' + message(restoreError) };
        }
      }
      outcome ??= { ok: false, activeSha: active, previousSha: previous, staged: true,
        rolledBack: promoted, rollbackVerified: promoted, reason: message(error) };
    } finally {
      // Cleanup happens after the transaction. A shutdown error cannot undo a committed promotion.
      try { await instance.close(); } catch (error) {
        if (outcome) outcome.cleanupWarning = message(error);
      }
    }
    return outcome;
  }
  function deploy(attempt, scenario, validation, { failHealth = false } = {}) {
    const candidate = accepted.get(validation);
    if (!candidate || !isDeepStrictEqual(candidate.regression, publicCase(scenario))) throw new Error('Scenario differs from validated contract.');
    const next = queue.then(() => promote(attempt, validation, failHealth));
    queue = next.catch(() => {});
    return next;
  }
  return Object.freeze({ baselineSha, activeSha: () => active, recoveryReady: () => !recoveryPending,
    activeArtifact: () => current.artifact, invoke: (fixture) => current.app(fixture),
    begin, release, validate, deploy });
}

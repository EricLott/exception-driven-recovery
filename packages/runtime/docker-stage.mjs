import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual, promisify } from 'node:util';
import { compile } from './build.mjs';

const run = promisify(execFile);
const workerSource = new URL('./container-worker.mjs', import.meta.url);

function checkArtifact(artifact) {
  if (!artifact || !/^[a-f0-9]{40}$/.test(artifact.candidateSha) ||
      !(artifact.baseSha === null || /^[a-f0-9]{40}$/.test(artifact.baseSha)) ||
      !/^[a-f0-9]{64}$/.test(artifact.bundleSha256))
    throw new Error('A versioned release artifact is required.');
  // The authorization service must separately bind this digest and revision to
  // its target. Independently reconstruct the closed-grammar compiler output.
  const rebuilt = compile(artifact.sources);
  if (!isDeepStrictEqual(artifact.modules, rebuilt.modules) ||
      createHash('sha256').update(JSON.stringify(artifact.modules)).digest('hex') !== artifact.bundleSha256)
    throw new Error('Artifact does not match its restricted source and digest.');
}

export function createDockerStage(options) {
  return (_invoke, smokeCases, artifact) => openDockerArtifact(options, artifact, smokeCases);
}

/** Start one isolated instance on an explicitly selected local Docker engine. */
export async function openDockerArtifact({ imageId, context = 'default', onEvidence }, artifact, smokeCases) {
  if (!/^sha256:[0-9a-f]{64}$/.test(imageId) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(context))
    throw new Error('Select an immutable local Docker image ID and named local context.');
  // Copy before awaiting the CLI. Neither caller mutation nor model-controlled
  // fields can change later requests, runner options, credentials or mounts.
  artifact = structuredClone(artifact);
  smokeCases = structuredClone(smokeCases);
  if (!Array.isArray(smokeCases) || !smokeCases.length) throw new Error('Declare at least one smoke case.');
  checkArtifact(artifact);
  const env = { ...process.env };
  for (const name of ['DOCKER_CONTEXT', 'DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']) delete env[name];
  const prefix = ['--context', context];
  async function docker(...args) {
    return (await run('docker', [...prefix, ...args], { env, windowsHide: true, timeout: 30000, maxBuffer: 1048576 })).stdout.trim();
  }
  const endpoint = await docker('context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}');
  if (!endpoint.startsWith('unix:///') && !endpoint.toLowerCase().startsWith('npipe:////./pipe/'))
    throw new Error('The isolated adapter requires a local Docker endpoint.');
  if (!['null', '{}'].includes(await docker('image', 'inspect', imageId, '--format', '{{json .Config.Volumes}}')))
    throw new Error('The stage image must have no declared volumes.');
  const source = await readFile(workerSource, 'utf8');
  const name = 'edr-isolated-' + randomUUID();
  const id = await docker('create', '--pull=never', '--rm', '--name', name, '--label', 'edr.disposable=true',
    '--interactive', '--read-only', '--user', '65532:65532', '--network', 'none', '--cap-drop', 'ALL',
    '--pids-limit', '64', '--cpus', '0.5', '--memory', '256m', '--memory-swap', '256m',
    '--security-opt', 'no-new-privileges:true', '--entrypoint', 'node', imageId,
    '--input-type=module', '--eval', source + '\nawait runContainerWorker();');
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Docker did not identify the stage container.');
  let child, evidence, closed, terminate, failure, next = 0, inject = false;
  const pending = new Map();
  function settleError(error) {
    failure = error;
    for (const outstanding of pending.values()) outstanding.reject(error);
    pending.clear();
  }
  function request(kind, data = {}) {
    if (failure || closed) return Promise.reject(failure ?? new Error('Stage is closed.'));
    if (pending.size >= 32) return Promise.reject(new Error('Stage request capacity exceeded.'));
    const sequence = ++next;
    const body = JSON.stringify({ id: sequence, kind, ...data }) + '\n';
    if (Buffer.byteLength(body) > 1024 * 1024) return Promise.reject(new Error('Stage request is too large.'));
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(sequence);
        reject(new Error('Stage request timed out.'));
      }, kind === 'load' ? 20000 : 5000);
      pending.set(sequence, {
        resolve(value) { clearTimeout(timeout); resolve(value); },
        reject(error) { clearTimeout(timeout); reject(error); },
      });
      child.stdin.write(body, error => { if (error) settleError(new Error('Stage input closed.')); });
    });
  }
  function close() {
    if (!closed) {
      settleError(new Error('Stage is closed.'));
      closed = (async () => {
        child?.stdin.end();
        // Only remove the immutable ID returned by our own successful create.
        try { await docker('rm', '--force', id); } catch (error) {
          // An exited worker may already have been removed by the engine.
          if (!/no such (container|object)|removal of container .* already in progress/i.test(error.stderr ?? '')) throw error;
        }
        await terminate;
      })();
    }
    return closed;
  }
  try {
    const inspect = JSON.parse(await docker('inspect', id, '--format', '{{json .}}'));
    const host = inspect.HostConfig;
    if (inspect.Image !== imageId || inspect.Mounts.length || !host.AutoRemove || host.NetworkMode !== 'none' || !host.ReadonlyRootfs ||
        host.Privileged || !host.CapDrop.includes('ALL') || host.PidsLimit !== 64 ||
        host.Memory !== 268435456 || host.NanoCpus !== 500000000 || inspect.Config.User !== '65532:65532')
      throw new Error('Created container differs from approved staging restrictions.');
    child = spawn('docker', [...prefix, 'start', '--attach', '--interactive', id],
      { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    terminate = new Promise(resolve => {
      child.once('error', () => { settleError(new Error('Stage process unavailable.')); resolve(); });
      child.once('close', () => { settleError(new Error('Stage process ended.')); resolve(); });
    });
    child.stdin.on('error', () => settleError(new Error('Stage input closed.')));
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      try {
        const response = JSON.parse(line);
        const task = pending.get(response.id);
        if (!task) return;
        pending.delete(response.id);
        if (response.ok === true) task.resolve(response.value);
        else task.reject(new Error('Isolated application check failed: ' + String(response.error).slice(0, 200)));
      } catch { settleError(new Error('Invalid stage response.')); }
    });
    const facts = await request('load', { candidateSha: artifact.candidateSha, bundleSha256: artifact.bundleSha256,
      modules: artifact.modules, smoke: smokeCases });
    if (facts.bundleSha256 !== artifact.bundleSha256 || facts.candidateSha !== artifact.candidateSha)
      throw new Error('The isolated worker returned an unexpected release identity.');
    evidence = { ...facts, imageId, containerId: id, network: host.NetworkMode, mounts: inspect.Mounts.length,
      pidsLimit: host.PidsLimit, memoryBytes: host.Memory, cpuLimit: host.NanoCpus / 1e9 };
    if (onEvidence) await onEvidence(structuredClone(evidence));
    return {
      async health() {
        if (inject) { await request('fail'); inject = false; }
        try { return await request('health') === true; } catch { return false; }
      },
      invoke: test => request('invoke', { test }),
      fail() { inject = true; },
      evidence: () => structuredClone(evidence),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { createRuntime } from './index.mjs';
import { git } from './git.mjs';
import { stage } from './staging.mjs';

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'edr-r-'));
  const file = 'rules/balance.ts', sampleRoot = path.join(directory, 'src');
  await mkdir(path.join(sampleRoot, 'rules'), { recursive: true });
  const source = 'export function balance(row: any): any { return row.available + row.used; }\n';
  await writeFile(path.join(sampleRoot, file), source);
  const scenario = { operation: 'balance', path: file, input: { available: 13, used: 4 }, expected: 9 };
  return {
    options: { directory: path.join(directory, 'r'), sampleRoot, permittedFiles: [file],
      existingTests: [{ operation: 'balance', input: { available: 13, used: 0 }, expected: 13 }] },
    scenario, proposal: { edits: [{ path: file, content: source.replace('+', '-') }],
      regression: { operation: scenario.operation, input: scenario.input, expected: scenario.expected } },
    diagnostic: { ranked: [{ path: file, stack: true }] },
  };
}

test('process loss after provisional promotion restores a verified release and releases the owner lock', async () => {
  const f = await fixture(), repo = path.join(f.options.directory, 'repository');
  const child = fork(new URL('./test-fixtures/promotion-worker.mjs', import.meta.url), [], {
    execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
  });
  const ended = once(child, 'exit');
  try {
    const ready = once(child, 'message', { signal: AbortSignal.timeout(35000) });
    child.send(f);
    expect((await ready)[0]).toEqual({ afterRefSwitch: true });
    const provisional = await git(repo, 'rev-parse', 'refs/edr/active');
    const healthy = await git(repo, 'rev-parse', 'refs/edr/rollback');
    expect(provisional).not.toBe(healthy);
    await expect(createRuntime(f.options)).rejects.toThrow('live runtime owner');
    child.kill();
    await ended;
    const resumed = await createRuntime(f.options);
    try {
      expect(resumed.activeSha()).toBe(healthy);
      expect(resumed.invoke(f.options.existingTests[0])).toBe(13);
      expect(() => resumed.invoke(f.scenario)).toThrow();
      expect(await git(repo, 'rev-parse', 'refs/edr/active')).toBe(healthy);
      expect(await git(repo, 'for-each-ref', 'refs/edr/rollback')).toBe('');
      expect(await readdir(path.join(f.options.directory, 'w'))).toEqual([]);
    } finally { await resumed.close(); }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await ended;
  }
});

test('competing candidates cannot both promote, and a staging shutdown error preserves the committed result', async () => {
  const f = await fixture();
  const runtime = await createRuntime({ ...f.options, async stageInstance(app, cases) {
    const instance = await stage(app, cases);
    return { ...instance, async close() { await instance.close(); throw new Error('simulated cleanup failure'); } };
  } });
  const attempts = await Promise.all([runtime.begin(), runtime.begin()]);
  try {
    const accepted = await Promise.all(attempts.map(a => runtime.validate(a, f.scenario, f.proposal, f.diagnostic)));
    expect(accepted.every(result => result.ok)).toBe(true);
    const results = await Promise.all(accepted.map((v, i) => runtime.deploy(attempts[i], f.scenario, v)));
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect(results.find(r => r.ok).cleanupWarning).toBe('simulated cleanup failure');
    expect(results.find(r => !r.ok).reason).toContain('active version changed');
    expect(runtime.invoke(f.scenario)).toBe(9);
  } finally {
    await Promise.all(attempts.map(a => runtime.release(a)));
    await runtime.close();
  }
});

test('failed rollback verification retains the journal and rejects new repairs until restart', async () => {
  const f = await fixture();
  let priorBundle, pristine;
  const runtime = await createRuntime({ ...f.options, async stageInstance(app, cases) {
    const instance = await stage(app, cases);
    let probes = 0;
    return { ...instance, async health() {
      if (++probes === 2) { await writeFile(priorBundle, '{}'); return false; }
      return instance.health();
    } };
  } });
  priorBundle = path.join(f.options.directory, 'releases', runtime.baselineSha, 'bundle.json');
  pristine = await readFile(priorBundle);
  const attempt = await runtime.begin();
  try {
    const accepted = await runtime.validate(attempt, f.scenario, f.proposal, f.diagnostic);
    const result = await runtime.deploy(attempt, f.scenario, accepted);
    expect(result).toMatchObject({ ok: false, rolledBack: false, rollbackVerified: false, recoveryPending: true });
    expect(runtime.recoveryReady()).toBe(false);
    await expect(runtime.begin()).rejects.toThrow('pending rollback');
    expect(runtime.invoke(f.options.existingTests[0])).toBe(13);
  } finally {
    await runtime.release(attempt);
    await runtime.close();
  }
  expect(runtime.recoveryReady()).toBe(false);
  await expect(createRuntime(f.options)).rejects.toThrow('artifact integrity');
  await writeFile(priorBundle, pristine);
  const resumed = await createRuntime(f.options);
  expect(resumed.activeSha()).toBe(resumed.baselineSha);
  expect(resumed.recoveryReady()).toBe(true);
  await resumed.close();
});

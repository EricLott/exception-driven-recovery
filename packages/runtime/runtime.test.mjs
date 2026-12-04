import { test, expect } from 'vitest';
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRuntime } from './index.mjs';
import { git } from './git.mjs';

test('compiled candidates need independent evidence; failed health checks restore the prior release', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'edr-policy-'));
  const source = path.join(dir, 'sample');
  await mkdir(path.join(source, 'business'), { recursive: true });
  const file = 'business/allowance.ts';
  const initial = 'export function allowance(row: any): any {\n  return row.total + row.retained;\n}\n';
  await writeFile(path.join(source, file), initial);
  const scenario = { operation: 'allowance', path: file, input: { total: 25, retained: 3 }, expected: 22 };
  let validationAllowed = true, policyAllowed = true;
  const options = {
    directory: path.join(dir, 'local'), sampleRoot: source, permittedFiles: [file],
    existingTests: [{ operation: 'allowance', input: { total: 7, retained: 0 }, expected: 7 }],
    validateCandidate: ({ runCase }) => validationAllowed && runCase(scenario) === 22,
    approveCandidate: ({ confidence }) => policyAllowed && confidence > 0.9,
  };
  const runtime = await createRuntime(options);
  await expect(createRuntime(options)).rejects.toThrow('live runtime owner');
  const original = runtime.activeSha();
  expect(() => runtime.invoke(scenario)).toThrow();
  const makeProposal = (content) => ({
    confidence: 1, edits: [{ path: file, content }], regression: {
      operation: scenario.operation, input: scenario.input, expected: scenario.expected,
    },
  });
  const valid = makeProposal(initial.replace('+', '-'));
  const evidence = { ranked: [{ path: file, stack: true }] };
  async function run(proposal, diagnostic = evidence, action) {
    const attempt = await runtime.begin(original);
    try {
      const result = await runtime.validate(attempt, scenario, proposal, diagnostic);
      if (action) await action(attempt, result);
      return result;
    } finally {
      await runtime.release(attempt);
    }
  }
  const protectedEdit = { ...valid, edits: [{ ...valid.edits[0], path: 'auth/allowance.ts' }] };
  expect((await run(protectedEdit)).decision).toBe('Escalated');
  const differentFault = await run(valid, { ...evidence, incident: { stack: 'TypeError\n    at business/other.ts:7:2' } });
  expect(differentFault.checks[0].passed).toBe(false);
  expect((await run(makeProposal(initial.replace('row.total + row.retained', '22')))).decision).toBe('Failed');
  expect((await run(valid, {})).confidence).toBeLessThanOrEqual(0.9);
  validationAllowed = false;
  expect((await run(valid)).decision).toBe('Failed');
  validationAllowed = true;
  policyAllowed = false;
  expect((await run(valid)).decision).toBe('Escalated');
  policyAllowed = true;
  await run(valid, evidence, async (attempt, result) => {
    expect(result.ok).toBe(true);
    const rollback = await runtime.deploy(attempt, scenario, result, { failHealth: true });
    expect(rollback.rolledBack, rollback.reason).toBe(true);
    expect(rollback.rollbackVerified).toBe(true);
    expect(runtime.activeSha()).toBe(original);
    expect(() => runtime.invoke(scenario)).toThrow();
  });
  await run(valid, evidence, async (attempt, result) => {
    expect(result.diff).toContain('diff --git');
    expect(result.confidence).toBeGreaterThan(0.9);
    expect((await runtime.deploy(attempt, scenario, result)).ok).toBe(true);
    expect(runtime.invoke(scenario)).toBe(22);
    const bundle = await readFile(path.join(options.directory, 'releases', runtime.activeSha(), 'bundle.json'), 'utf8');
    expect(JSON.parse(bundle)['business/allowance.js']).toContain('exports.allowance');
  });
  await run(valid, evidence, async (attempt, result) => {
    expect((await runtime.deploy(attempt, scenario, result)).reason).toContain('active version changed');
  });
  const deployedSha = runtime.activeSha();
  await runtime.close();
  expect(() => runtime.invoke(scenario)).toThrow('closed');
  const reopened = await createRuntime(options);
  expect(reopened.invoke(scenario)).toBe(22);
  expect(reopened.activeSha()).toBe(deployedSha);
  const next = { ...scenario, input: { total: 12, retained: 2, rounded: true }, expected: 14 };
  const nextAttempt = await reopened.begin();
  try {
    const revert = { ...valid, edits: [{ path: file, content: initial }], regression: {
      operation: next.operation, input: next.input, expected: next.expected,
    } };
    const rejected = await reopened.validate(nextAttempt, next, revert, evidence);
    expect(rejected.decision).toBe('Failed');
    expect(rejected.checks.find((item) => item.name === 'Existing tests')?.passed).toBe(false);
  } finally {
    await reopened.release(nextAttempt);
  }
  // Simulate a host crash between active ref promotion and its health confirmation.
  await reopened.close();
  await git(path.join(options.directory, 'repository'), 'update-ref', 'refs/edr/rollback', original);
  const previousArtifact = path.join(options.directory, 'releases', original, 'bundle.json');
  const priorBytes = await readFile(previousArtifact);
  await writeFile(previousArtifact, '{}');
  await expect(createRuntime(options)).rejects.toThrow('artifact integrity');
  expect(await readFile(previousArtifact, 'utf8')).toBe('{}');
  expect(await git(path.join(options.directory, 'repository'), 'rev-parse', 'refs/edr/rollback')).toBe(original);
  await writeFile(previousArtifact, priorBytes);
  const restored = await createRuntime(options);
  expect(restored.activeSha()).toBe(original);
  expect(() => restored.invoke(scenario)).toThrow();
  await restored.close();
  // A dirty baseline must never be served as if it matched the recorded SHA.
  await writeFile(path.join(options.directory, 'repository', file), initial.replace('+', '-'));
  await expect(createRuntime(options)).rejects.toThrow('differs from the committed release');
});

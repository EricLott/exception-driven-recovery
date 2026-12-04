import { mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { createRuntime } from './index.mjs';
import { openDockerArtifact, createDockerStage } from './docker-stage.mjs';
import { existingTests, scenarios } from '../../sample/catalog.mjs';

test('rejects a mutable stage image and altered compiled modules before Docker starts', async () => {
  const runtime = await createRuntime({ directory: await mkdtemp(path.join(tmpdir(), 'edr-img-')) });
  try {
    const artifact = runtime.activeArtifact();
    expect(Object.isFrozen(artifact.modules)).toBe(true);
    expect(Object.isFrozen(artifact.sources)).toBe(true);
    await expect(openDockerArtifact({ imageId: 'node:latest' }, artifact, [existingTests[0]])).rejects.toThrow('immutable');
    const changed = { ...artifact, modules: { ...artifact.modules, 'extra.js': 'module.exports = 0;' } };
    await expect(openDockerArtifact({ imageId: 'sha256:' + 'c'.repeat(64) }, changed, [existingTests[0]]))
      .rejects.toThrow('does not match');
  } finally { await runtime.close(); }
});

const imageId = process.env.EDR_TEST_DOCKER_IMAGE;
test.skipIf(!imageId)('promotes a sandbox-replayed candidate and serves its exact artifact in two isolated application nodes', async () => {
  const evidence = [];
  const options = { context: process.env.EDR_TEST_DOCKER_CONTEXT ?? 'default', imageId, onEvidence: facts => evidence.push(facts) };
  const runtime = await createRuntime({ directory: await mkdtemp(path.join(tmpdir(), 'edr-dual-')), stageInstance: createDockerStage(options) });
  const scenario = scenarios.find(s => s.id === 'null-reference');
  const attempt = await runtime.begin();
  const initial = await readFile(path.join(attempt.path, scenario.path), 'utf8');
  const candidate = initial.replace('row.account.owner.name', '(row.account.owner?.name ?? row.queueOwner)');
  const nodes = [];
  try {
    const validated = await runtime.validate(attempt, scenario, {
      regression: { operation: scenario.operation, input: scenario.input, expected: scenario.expected },
      edits: [{ path: scenario.path, content: candidate }],
    }, { ranked: [{ path: scenario.path, stack: true }] });
    expect(validated.ok, validated.reason).toBe(true);
    expect((await runtime.deploy(attempt, scenario, validated)).ok).toBe(true);
    const artifact = runtime.activeArtifact();
    for (let i = 0; i < 2; i++) nodes.push(await openDockerArtifact(options, artifact, [scenario]));
    for (const node of nodes) {
      expect(await node.health()).toBe(true);
      expect(await node.invoke(scenario)).toEqual(scenario.expected);
      expect(node.evidence()).toMatchObject({ candidateSha: validated.candidateSha, bundleSha256: artifact.bundleSha256,
        uid: 65532, gid: 65532, network: 'none', mounts: 0, rootReadOnly: true, noNewPrivileges: true,
        osReadable: true, scratchWriteErrno: 'EROFS' });
    }
    expect(new Set(evidence.map(facts => facts.containerId)).size).toBe(3);
    nodes[0].fail();
    expect(await nodes[0].health()).toBe(false);
    expect(await nodes[1].invoke(scenario)).toEqual(scenario.expected);
    console.log('isolated staging evidence', JSON.stringify(evidence));
  } finally {
    await Promise.allSettled(nodes.map(node => node.close()));
    await runtime.release(attempt);
    await runtime.close();
  }
}, 120000);

import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { createRecovery } from '../../packages/core/orchestrator.mjs';

it('restores a stopped local lab with its deployed repair, incident history, and release evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'edr-restore-'));
  const original = join(root, 'a');
  const snapshot = join(root, 'b');
  let service;
  try {
    service = await createRecovery({ directory: original });
    const scenarioId = 'null-reference';
    const failure = await service.invoke(scenarioId);
    expect(failure.ok).toBe(false);
    const started = service.report({ ...failure, scenarioId });
    const record = await service.wait(started.id);
    expect(record.state).toBe('Recovered');
    expect(record.result.deployment.activeSha).not.toBe(failure.sha);
    await service.close();
    service = null;

    // Snapshot only while stopped. The SQLite connection has closed and the
    // deployment runtime has released its worktrees and ownership lock.
    await mkdir(join(snapshot, 'deployment'), { recursive: true });
    for (const name of ['incidents.sqlite', 'deployment/repository', 'deployment/releases']) {
      await cp(join(original, name), join(snapshot, name),
        { recursive: true, force: false, errorOnExist: true });
    }

    service = await createRecovery({ directory: snapshot });
    expect(service.runtime.activeSha()).toBe(record.result.deployment.activeSha);
    expect(await service.invoke(scenarioId)).toMatchObject({ ok: true, value: 'West desk' });
    expect(service.store.get(started.id)).toMatchObject({ state: 'Recovered', occurrences: 1 });
    expect(service.store.recall('ownerName')[0].incidentId).toBe(started.id);
  } finally {
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('can report or validate a repair while release authority stays with the operator', async () => {
  const root = await mkdtemp(join(tmpdir(), 'edr-handoff-'));
  try {
    for (const [index, releaseMode] of ['report-only', 'validate-only'].entries()) {
      const service = await createRecovery({ directory: join(root, String(index)), releaseMode });
      try {
        const scenarioId = 'null-reference';
        const failure = await service.invoke(scenarioId);
        const incident = service.report({ ...failure, scenarioId });
        const result = await service.wait(incident.id);
        expect(result.state).toBe('Escalated');
        expect(result.timeline.some(step => step.state === 'Deploying')).toBe(false);
        if (releaseMode === 'report-only') expect(result.result.candidateSha).toBeUndefined();
        else expect(result.result.candidateSha).toMatch(/^[a-f0-9]{40}$/);
        expect(service.runtime.activeSha()).toBe(failure.sha);
      } finally { await service.close(); }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

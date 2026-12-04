import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createRecovery } from '../../packages/core/orchestrator.mjs';
import { proposeRepair } from '../../packages/repair/index.mjs';

it('retains failed model validation evidence and revalidates a bounded repair in a clean worktree', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'edr-reviewed-'));
  const service = await createRecovery({ directory, provider: 'hybrid-reviewed', verifiedFallback: true,
    agent: async (context, { provider }) => {
      if (provider === 'offline') return proposeRepair(context, { provider });
      const { operation, input, expected } = context.incident;
      const target = context.ranked.find(file => file.symbol === operation);
      return { provider, decisionSource: 'ollama', repairSource: 'offline',
        regression: { operation, input, expected },
        edits: [{ path: target.path, content: target.source.replace(/return .*;/u, 'return row.queueOwner;') }],
        usage: { inputTokens: 20, outputTokens: 5 } };
    } });
  try {
    const scenarioId = 'null-reference';
    const observed = await service.invoke(scenarioId);
    const start = service.report({ ...observed, scenarioId });
    const result = await service.wait(start.id);
    expect(result.state).toBe('Recovered');
    expect(result.result.primaryCandidate).toMatchObject({
      decisionSource: 'ollama', checks: expect.arrayContaining([expect.objectContaining({ name: 'Existing tests', passed: false })]),
    });
    expect(result.result).toMatchObject({
      decisionSource: 'offline', repairSource: 'offline', usage: { inputTokens: 20, outputTokens: 5 },
    });
    expect(await service.invoke(scenarioId)).toMatchObject({ ok: true, value: 'West desk' });
  } finally {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  }
});

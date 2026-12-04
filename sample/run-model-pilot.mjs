import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRecovery } from '../packages/core/orchestrator.mjs';
import { proposeRepair } from '../packages/repair/index.mjs';
import { scenarios } from './catalog.mjs';

// Run from the repository root with an installed loopback Ollama model.
// Each run has its own baseline, database and Git worktree.
const root = fileURLToPath(new URL('../', import.meta.url));
const scenarioId = process.argv[2] || 'calculation';
const model = process.argv[3] || 'gemma3:4b';
const scenario = scenarios.find(item => item.id === scenarioId);
if (!scenario) throw new Error('Unknown scenario');
const started = new Date();
const pilotId = randomUUID();
const host = await createRecovery({
  directory: path.join(root, '.edr', 'model-pilots', pilotId), mode: 'dependency', provider: 'ollama',
  agent: (ctx, opts) => proposeRepair(ctx, { ...opts, model }),
});
try {
  const original = await host.invoke(scenarioId);
  if (original.ok) throw new Error('The fresh baseline did not reproduce the failure');
  const job = host.report({ scenarioId, sha: original.sha, error: original.error });
  const result = await host.wait(job.id);
  const replay = await host.invoke(scenarioId);
  const evidence = { started: started.toISOString(), provider: 'ollama', model, scenarioId,
    slaMs: host.slaMs, incident: result.id, state: result.state, userState: result.userState,
    originalSha: original.sha, activeSha: host.runtime.activeSha(), originalObserved: !original.ok,
    replayPassed: replay.ok, durationMs: result.finishedAt - result.createdAt, phases: result.phases, result: result.result };
  const dest = path.join(root, 'sample', 'evidence');
  await mkdir(dest, { recursive: true });
  const name = 'model-pilot-' + started.toISOString().replace(/[:.]/g, '-') + '.json';
  await writeFile(path.join(dest, name), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify({ file: path.join('sample', 'evidence', name), state: result.state,
    rootCause: result.result.rootCause, durationMs: evidence.durationMs, usage: result.result.usage, replayPassed: replay.ok }));
} finally {
  await host.close();
}

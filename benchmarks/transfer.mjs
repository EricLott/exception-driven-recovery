import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRecovery } from '../packages/core/orchestrator.mjs';
import { createRuntime } from '../packages/runtime/index.mjs';

// A separate experiment created after the repair providers. Only the faulty
// application is copied into the worktree. The runner keeps all oracles here.
const root = fileURLToPath(new URL('../', import.meta.url));
const seed = 241107;
let generator = seed;
function draw(limit) {
  generator = (Math.imul(generator, 1664525) + 1013904223) >>> 0;
  return generator % limit;
}
const domains = [
  ['trainingSeats', 'courseCapacity', 'enrolled', 'instructorHolds'],
  ['availableBerths', 'vesselCapacity', 'passengerBookings', 'crewHolds'],
  ['unassignedDesks', 'deskCapacity', 'assignedDesks', 'visitorHolds'],
];
const [operation, capacity, assigned, held] = domains[draw(domains.length)];
const file = 'business/capacity.ts';
const erroneous = 'export function ' + operation + '(row: any): any {\n  return row.' +
  capacity + ' - row.' + assigned + ' + row.' + held + ';\n}\n';
const fixture = (total, booked, reserved) => ({
  operation, input: { [capacity]: total, [assigned]: booked, [held]: reserved },
  expected: total - [booked, reserved].reduce((sum, n) => sum + n, 0),
});
const observation = fixture(70 + draw(25), 15 + draw(30), 3 + draw(10));
const scenario = { id: 'transfer-capacity', name: 'Available capacity', path: file, ...observation };
const existing = [fixture(0, 0, 0), fixture(85, 43, 0), fixture(71, 71, 0)];
const holdouts = [fixture(20, 5, 15), fixture(20, 0, 0), fixture(20, 0, 20)];
for (let i = 0; i < 7; i++) {
  const booked = 1 + draw(45), reserved = 1 + draw(19);
  holdouts.push(fixture(booked + reserved + draw(45), booked, reserved));
}
async function results(runtime, cases) {
  return cases.map((c) => {
    try { runtime.invoke(c); return true; } catch { return false; }
  });
}
const parent = path.join(root, '.edr-bench');
await mkdir(parent, { recursive: true });
const data = await mkdtemp(path.join(parent, 'x'));
const sampleRoot = path.join(data, 'app');
await mkdir(path.join(sampleRoot, 'business'), { recursive: true });
await writeFile(path.join(sampleRoot, file), erroneous);
const rows = [];
const startedAt = new Date().toISOString();
for (const provider of ['offline', 'ollama']) {
  const directory = path.join(data, provider);
  const runtime = await createRuntime({ directory: path.join(directory, 'r'), sampleRoot,
    existingTests: existing, permittedFiles: [file] });
  const service = await createRecovery({ directory, runtime, scenarios: [scenario], mode: 'memory',
    provider, slaMs: 120000 });
  try {
    const observed = await service.invoke(scenario.id);
    if (observed.ok) throw new Error('The transfer fixture did not fail.');
    const before = await results(runtime, holdouts);
    const first = service.report({ scenarioId: scenario.id, sha: observed.sha, error: observed.error });
    const incident = await service.wait(first.id);
    const after = await results(runtime, holdouts);
    const replay = await service.invoke(scenario.id);
    rows.push({
      provider, model: provider === 'ollama' ? 'gemma3:4b' : null,
      baselineSha: observed.sha, activeSha: runtime.activeSha(), observedException: observed.error,
      incidentId: incident.id, lifecycle: incident.state, userOutcome: incident.userState,
      durationMs: incident.finishedAt - incident.createdAt, phases: incident.phases,
      usage: incident.result.usage ?? null, confidence: incident.result.confidence ?? null,
      rootCause: incident.result.rootCause, reason: incident.result.reason ?? incident.timeline.at(-1).message,
      checks: incident.result.checks ?? [], diff: incident.result.diff ?? null,
      deployment: incident.result.deployment ?? null, replaySucceeded: replay.ok,
      passedBefore: before.filter(Boolean).length, passedAfter: after.filter(Boolean).length,
      holdoutCount: holdouts.length, holdoutResults: holdouts.map((_, i) => ({ before: before[i], after: after[i] })),
      timeline: incident.timeline,
    });
    console.log(provider, incident.state, incident.userState, incident.finishedAt - incident.createdAt, 'ms');
  } finally {
    await service.close();
  }
}
const output = path.resolve(root, process.argv[2] ?? path.join(data,'transfer.json'));
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), seed,
  generator: '32-bit LCG, multiplier 1664525, increment 1013904223; choose domain, then input fields',
  source: { path: file, operation, erroneous }, capture: observation,
  existingTestCount: existing.length, holdouts, slaMs: 120000,
  method: 'One cold incident per provider with the same new source. Each provider sees only the captured contract and ranked application source. The host evaluates all holdouts after release. No retries.',
  environment: { node: process.version, platform: process.platform, arch: process.arch }, rows,
}, null, 2) + '\n');
console.log(output);

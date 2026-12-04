import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRecovery } from '../packages/core/orchestrator.mjs';
import { createRuntime } from '../packages/runtime/index.mjs';

// Independent evaluator. All literals below stay in this process. Only the
// original faulty source, operation, observed input and expected result are
// eligible for diagnostic retrieval.
const { values } = parseArgs({ options: {
  provider: { type: 'string', default: 'offline' }, model: { type: 'string' }, output: { type: 'string' },
  'model-port': { type: 'string', default: '11434' },
  'verified-fallback': { type: 'boolean', default: false },
} });
if (!['offline', 'hybrid', 'hybrid-model-first', 'hybrid-reviewed', 'ollama', 'ollama-keyed'].includes(values.provider))
  throw new Error('Unsupported provider.');
const modelPort = Number(values['model-port']);
if (!Number.isInteger(modelPort) || modelPort < 1 || modelPort > 65535) throw new Error('Invalid local model port.');
const verifiedFallback = values['verified-fallback'];
if (verifiedFallback && values.provider !== 'hybrid-reviewed') throw new Error('Verified fallback requires model-reviewed repair.');
const fixtures = [
  {
    name: 'branch-field', operation: 'quotedUnitPrice', expression: 'row.bulk ? row.retail : row.retail',
    fields: ['bulk', 'retail', 'wholesale'], capture: [[true, 49, 27], 27],
    existing: [[[false, 19, 11], 19], [[false, 0, 23], 0]],
    holdouts: [[[true, 120, 93], 93], [[true, 18, 0], 0], [[false, 24, 22], 24]],
  }, {
    name: 'grouped-arithmetic', operation: 'expandedDispatchCost', expression: 'row.ordered + row.extra * row.rate',
    fields: ['ordered', 'extra', 'rate'], capture: [[4, 2, 5], 30],
    existing: [[[0, 6, 9], 54], [[5, 3, 1], 8]],
    holdouts: [[[3, 1, 20], 80], [[5, 0, 7], 35], [[0, 4, 3], 12]],
  }, {
    name: 'nested-fallback', operation: 'dispatchGate', expression: 'row.routes[0].hub.code',
    fields: ['routes', 'backup'], capture: [[[{ hub: null }], { hub: { code: 'T-19' } }], 'T-19'],
    existing: [[[[{ hub: { code: 'E-7' } }], { hub: { code: 'S-2' } }], 'E-7']],
    holdouts: [[[[{ hub: null }], { hub: { code: 'W-8' } }], 'W-8'],
      [[[{ hub: { code: '' } }], { hub: { code: 'W-8' } }], ''],
      [[[{ hub: { code: 'N-4' } }], { hub: { code: 'Z' } }], 'N-4']],
  }, {
    name: 'rate-normalization', operation: 'commissionCents', expression: 'row.netCents * row.percent',
    fields: ['netCents', 'percent'], capture: [[7000, 4], 280],
    existing: [[[0, 7], 0], [[500, 0], 0]],
    holdouts: [[[4500, 6], 270], [[2000, 1], 20], [[800, 100], 800]],
  }, {
    name: 'mixed-sign-accounting', operation: 'closingCash', expression: 'row.opening + row.refunds - row.sales',
    fields: ['opening', 'refunds', 'sales'], capture: [[200, 15, 60], 245],
    existing: [[[100, 5, 5], 100], [[0, 0, 0], 0]],
    holdouts: [[[20, 0, 4], 24], [[80, 12, 0], 68], [[330, 33, 18], 315]],
  },
];
const root = fileURLToPath(new URL('../', import.meta.url));
const resultRoot = path.join(root, '.edr-bench');
await mkdir(resultRoot, { recursive: true });
const work = await mkdtemp(path.join(resultRoot, 'a'));
const provider = values.provider, model = values.model ?? 'gemma3:4b';
const rows = [], startedAt = new Date().toISOString();
const providerSourceDigest = createHash('sha256');
const implementationDigest = createHash('sha256');
for (const dir of ['packages/repair', 'packages/core', 'packages/runtime']) {
  const names = (await readdir(path.join(root, dir))).filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs')).sort();
  for (const name of names) {
    const content = await readFile(path.join(root, dir, name));
    implementationDigest.update(JSON.stringify([dir, name])).update(content);
    if (dir === 'packages/repair') providerSourceDigest.update(name).update(content);
  }
}
let modelDigest = null;
if (provider !== 'offline') {
  try {
    const tags = await fetch('http://127.0.0.1:' + modelPort + '/api/tags', { signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (tags.ok) modelDigest = (await tags.json()).models?.find(entry => entry.name === model)?.digest ?? null;
  } catch { /* Keep the provider's actual failure and leave this optional identifier unknown. */ }
}
for (const [i, f] of fixtures.entries()) {
  const dir = path.join(work, String(i)), source = path.join(dir, 'src'), file = 'business/rule.ts';
  await mkdir(path.join(source, 'business'), { recursive: true });
  await writeFile(path.join(source, file), 'export function ' + f.operation + '(row: any): any {\n  return ' + f.expression + ';\n}\n');
  const asCase = ([fields, expected]) => ({ operation: f.operation,
    input: Object.fromEntries(f.fields.map((k, j) => [k, fields[j]])), expected });
  const scenario = { ...asCase(f.capture), id: f.name, path: file, name: f.operation, readOnly: true };
  const runtime = await createRuntime({ directory: path.join(dir, 'r'), sampleRoot: source,
    permittedFiles: [file], existingTests: f.existing.map(asCase) });
  const service = await createRecovery({ directory: dir, runtime, scenarios: [scenario], provider, model, modelPort, verifiedFallback });
  try {
    const before = await service.invoke(f.name);
    if (before.ok) throw new Error('The capture did not fail: ' + f.name);
    const incident = await service.wait(service.report({ scenarioId: f.name, sha: before.sha, error: before.error }).id);
    const replay = await service.invoke(f.name);
    const holdouts = f.holdouts.map(row => { try { runtime.invoke(asCase(row)); return true; } catch { return false; } });
    const promoted = runtime.activeSha() !== before.sha;
    const correct = incident.state === 'Recovered' && promoted && replay.ok && holdouts.every(Boolean);
    rows.push({ name: f.name, operation: f.operation, sha: before.sha, activeSha: runtime.activeSha(), provider,
      repairSource: incident.result.repairSource ?? incident.result.provider, modelAttempts: incident.result.modelAttempts,
      fallbackReason: incident.result.fallbackReason ?? null, regressionSource: incident.result.regressionSource ?? null,
      modelProtocol: incident.result.modelProtocol ?? null, decisionSource: incident.result.decisionSource ?? null,
      selection: incident.result.selection ?? null, primaryCandidate: incident.result.primaryCandidate ?? null,
      state: incident.state, userState: incident.userState, correct, onTime: correct && incident.userState === 'Recovered',
      promoted, invalidPromotion: promoted && !correct, replay: replay.ok, holdouts,
      durationMs: incident.finishedAt - incident.createdAt, usage: incident.result.usage, checks: incident.result.checks ?? [],
      reason: incident.result.reason ?? incident.timeline.at(-1).message, diff: incident.result.diff ?? '' });
    console.log(f.name, incident.state, 'holdouts', holdouts.filter(Boolean).length + '/3', rows.at(-1).durationMs + 'ms');
  } finally { await service.close(); }
}
const sum = name => rows.filter(r => r[name]).length;
const digest = createHash('sha256').update(JSON.stringify(fixtures)).digest('hex');
const report = { startedAt, finishedAt: new Date().toISOString(), provider, model: provider === 'offline' ? null : model,
  modelDigest, modelPort: provider === 'offline' ? null : modelPort, verifiedFallback,
  scope: 'Five fixed additional business defects, one unmodified capture, three host-only holdout outputs per defect, fresh stores.',
  corpusDigest: digest, providerSourceDigest: providerSourceDigest.digest('hex'),
  implementationDigest: implementationDigest.digest('hex'), node: process.version,
  summary: { count: rows.length, correct: sum('correct'), onTime: sum('onTime'), incorrectPromotions: sum('invalidPromotion') }, rows };
const out = path.resolve(values.output ?? path.join(work, 'audit.json'));
await mkdir(path.dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report.summary), out);

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createRecovery } from '../packages/core/orchestrator.mjs';
import { createRuntime } from '../packages/runtime/index.mjs';

// Evaluator-only corpus. Each repair receives one failing request and the faulty
// source. Existing tests and withheld requests stay in the evaluator.
const { values: args } = parseArgs({ options: {
  provider: { type: 'string', default: 'offline' },
  model: { type: 'string' },
  'model-port': { type: 'string', default: '11434' },
  'verified-fallback': { type: 'boolean', default: false },
  seed: { type: 'string', default: '552011' },
  output: { type: 'string' },
} });
const seed = Number(args.seed);
if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('Use an unsigned 32-bit seed.');
if (!['offline', 'ollama', 'ollama-keyed', 'hybrid', 'hybrid-model-first', 'hybrid-reviewed'].includes(args.provider))
  throw new Error('Unknown repair provider.');
const model = args.provider === 'offline' ? null : args.model ?? 'gemma3:4b';
const modelPort = Number(args['model-port']);
if (!Number.isInteger(modelPort) || modelPort < 1 || modelPort > 65535) throw new Error('Invalid local model port.');
const implementation = createHash('sha256');
for (const directory of ['packages/core', 'packages/repair', 'packages/runtime', 'benchmarks']) {
  const files = (await readdir(directory)).filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs')).sort();
  for (const name of files) {
    implementation.update(JSON.stringify([directory, name]));
    implementation.update(await readFile(path.join(directory, name)));
  }
}
let modelDigest = null;
if (model) {
  try {
    const response = await fetch('http://127.0.0.1:' + modelPort + '/api/tags',
      { signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (response.ok) modelDigest = (await response.json()).models?.find(item => item.name === model)?.digest ?? null;
  } catch { /* Preserve missing model metadata as unknown. */ }
}
let state = seed;
function integer(min, max) {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return min + Math.floor((state / 0x100000000) * (max - min + 1));
}

const families = {
  product(fields) {
    const [a, b] = fields;
    return { expression: `row.${a} + row.${b}`, input: [7, 13], existing: [[0, 0]],
      withheld: [[0, 13], [1, 5], [8, 10]], expected: ([left, right]) => left * right };
  },
  reversedComparison(fields) {
    const [a, b] = fields;
    return { expression: `row.${a} <= row.${b}`, input: [17, 10], existing: [[4, 4]],
      withheld: [[3, 12], [19, 7], [10, 10]], expected: ([left, right]) => left >= right };
  },
  inclusiveThreshold(fields) {
    const [a, b, c] = fields;
    return { expression: `row.${a} > row.${b} ? 0 : row.${c}`, input: [12, 12, 37], existing: [[14, 12, 37], [11, 12, 37]],
      withheld: [[0, 0, 4], [11, 12, 4], [12, 11, 4]], expected: ([amount, threshold, fee]) => amount >= threshold ? 0 : fee };
  },
  missingTerm(fields) {
    const [a, b, c] = fields;
    return { expression: `row.${a} - row.${b}`, input: [48, 9, 17], existing: [[20, 7, 0], [0, 0, 0]],
      withheld: [[23, 3, 3], [29, 0, 17], [61, 23, 31]], expected: ([total, assigned, reserved]) => total - assigned - reserved };
  },
  nullableField(fields) {
    const [a, b] = fields;
    return { expression: `row.${a}.name`, input: [null, 'Dispatch'], existing: [[{ name: 'Emery' }, 'Operations']],
      withheld: [[null, 'Packing'], [{ name: 'Leonie' }, 'Dispatch'], [{ name: '' }, 'Checking']],
      expected: ([record, fallback]) => record?.name ?? fallback };
  },
  preserveZero(fields) {
    const [a, b] = fields;
    return { expression: `row.${a} || row.${b}`, input: [0, 11], existing: [[12, 11], [null, 11]],
      withheld: [[0, 22], [21, 12], [null, 42]], expected: ([primary, fallback]) => primary ?? fallback };
  },
};
const operations = {
  product: [['shipmentValue','unitCount','unitRate'], ['orderCalories','portions','calories'], ['capacityBytes','blocks','blockSize'], ['jobCents','hours','hourlyCents']],
  reversedComparison: [['canLoadOrder','capacity','required'], ['canCoverShift','available','needed'], ['enoughTickets','issued','requested'], ['canShipParcel','limit','weight']],
  inclusiveThreshold: [['processingFee','balance','waiver','fee'], ['storageSurcharge','usage','credit','charge'], ['orderServiceFee','subtotal','minimum','fee'], ['deliveryFee','amount','threshold','rate']],
  missingTerm: [['openSeats','capacity','booked','reserved'], ['binsFree','totalBins','occupiedBins','blockedBins'], ['freeMinutes','availableMinutes','meetingMinutes','travelMinutes'], ['freeShifts','scheduled','assigned','held']],
  nullableField: [['deskContact','assignedDesk','defaultContact'], ['shiftContact','shiftLead','backupContact'], ['orderRepresentative','assignedRep','defaultRep'], ['accountReviewer','assignedReviewer','backupReviewer']],
  preserveZero: [['displayStock','reportedStock','cachedStock'], ['availableBudget','currentBudget','defaultBudget'], ['deliveryMinutes','reportedTime','estimatedTime'], ['serviceRadius','selectedRadius','defaultRadius']],
};

const corpus = [];
for (const [family, operationsForFamily] of Object.entries(operations)) {
  for (const [operation, ...fields] of operationsForFamily) {
    const rule = families[family](fields);
    const scale = integer(2, 8);
    const asCase = values => {
      const scaled = values.map(value => typeof value === 'number' ? scale * value : value);
      return { operation, input: Object.fromEntries(scaled.map((value, index) => [fields[index], value])),
        expected: rule.expected(scaled) };
    };
    const file = 'business/rule.ts';
    corpus.push({ family, file, source: `export function ${operation}(row: any): any {\n  return ${rule.expression};\n}\n`,
      current: { id: operation, name: operation, path: file, readOnly: true, ...asCase(rule.input) },
      existing: rule.existing.map(asCase), withheld: rule.withheld.map(asCase) });
  }
}

const benchmarkRoot = path.resolve('.edr-bench');
await mkdir(benchmarkRoot, { recursive: true });
const runRoot = await mkdtemp(path.join(benchmarkRoot, 'q'));
const startedAt = new Date().toISOString();
const rows = [];
for (const [index, item] of corpus.entries()) {
  const cell = path.join(runRoot, String(index));
  const source = path.join(cell, 'app');
  await mkdir(path.join(source, 'business'), { recursive: true });
  await writeFile(path.join(source, item.file), item.source);
  const runtime = await createRuntime({ directory: path.join(cell, 'r'), sampleRoot: source,
    permittedFiles: [item.file], existingTests: item.existing });
  const service = await createRecovery({ directory: cell, runtime, scenarios: [item.current],
    provider: args.provider, model: args.model, modelPort, verifiedFallback: args['verified-fallback'] });
  try {
    const failure = await service.invoke(item.current.id);
    if (failure.ok) throw new Error('Expected baseline failure for ' + item.current.id);
    const accepted = service.report({ scenarioId: item.current.id, sha: failure.sha, error: failure.error });
    const incident = await service.wait(accepted.id);
    const replay = await service.invoke(item.current.id);
    const verified = incident.state === 'Recovered' && replay.ok && runtime.activeSha() !== failure.sha;
    const passed = [];
    for (const holdout of item.withheld) {
      try { await runtime.invoke(holdout); passed.push(true); }
      catch { passed.push(false); }
    }
    const correct = verified && passed.every(Boolean);
    rows.push({ id: item.current.id, family: item.family, correct, verified, onTime: correct && incident.userState === 'Recovered',
      state: incident.state, userState: incident.userState, baselineSha: failure.sha, activeSha: runtime.activeSha(),
      holdouts: passed, phases: incident.phases,
      durationMs: incident.finishedAt - incident.createdAt,
      provider: incident.result.provider, rootCause: incident.result.rootCause,
      repairSource: incident.result.repairSource, modelAttempts: incident.result.modelAttempts,
      fallbackReason: incident.result.fallbackReason, regressionSource: incident.result.regressionSource,
      modelProtocol: incident.result.modelProtocol, decisionSource: incident.result.decisionSource,
      selection: incident.result.selection, primaryCandidate: incident.result.primaryCandidate,
      checks: incident.result.checks, usage: incident.result.usage });
    console.log(item.current.id, correct ? 'correct' : incident.state, rows.at(-1).durationMs + 'ms');
  } finally { await service.close(); }
}
const correct = rows.filter(row => row.correct).length;
const onTime = rows.filter(row => row.onTime).length;
const incorrect = rows.filter(row => row.state === 'Recovered' && !row.correct).length;
const report = { provider: args.provider, model, modelDigest, implementationDigest: implementation.digest('hex'),
  verifiedFallback: args['verified-fallback'],
  seed, startedAt, finishedAt: new Date().toISOString(),
  corpusDigest: createHash('sha256').update(JSON.stringify(corpus)).digest('hex'),
  summary: { count: rows.length, correct, onTime, incorrect, repairRate: correct / rows.length,
    onTimeRepairRate: onTime / rows.length }, rows };
const output = path.resolve(args.output ?? path.join(runRoot, 'quality.json'));
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report.summary), output);

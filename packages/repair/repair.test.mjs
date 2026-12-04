import { describe, expect, it, vi } from 'vitest';
import { createLocalizer, evaluate, executeCase, proposeRepair, validateSources } from './index.mjs';

const path = 'business/volume.ts';
const operation = 'storageVolume';
const sources = { [path]: 'export function storageVolume(row: any): any {\n  return row.crates - row.litres;\n}\n' };
const incident = { operation, input: { crates: 7, litres: 13 }, expected: 91, stack: 'RangeError\n    at business/volume.ts:2:10' };

describe('source repair', () => {
  it('repairs a function absent from the sample catalog and validates on an unseen input', async () => {
    const localizer = createLocalizer();
    const context = await localizer.diagnose({ sources, incident, sha: 'new-source', mode: 'stack' });
    const proposal = await proposeRepair(context);
    expect(proposal.edits).toHaveLength(1);
    expect(() => executeCase(sources, proposal.regression)).toThrow();
    const patched = { [path]: proposal.edits[0].content };
    expect(executeCase(patched, proposal.regression)).toBe(91);
    expect(executeCase(patched, { operation, input: { crates: 4, litres: 21 }, expected: 84 })).toBe(84);
  });

  it.each([
    ['row.open / row.assigned', { open: 5, assigned: 20 }, 4, { open: 8, assigned: 48 }, 6],
    ['row.offered - row.booked', { offered: 41, booked: 13, reserve: 6 }, 22, { offered: 28, booked: 4, reserve: 3 }, 21],
    ['row.tubes + row.packs * row.dose', { tubes: 2, packs: 5, dose: 13 }, 91, { tubes: 3, packs: 7, dose: 11 }, 110],
    ['row.floor + row.sheets + row.scrap', { floor: 11, sheets: 17, scrap: 5 }, 182, { floor: 4, sheets: 9, scrap: 6 }, 30],
    ['row.priority ? row.standard : row.rush', { priority: true, standard: 32, rush: 8 }, 8, { priority: false, standard: 42, rush: 7 }, 42],
  ])('generalizes the edit for %s across an independent input', async (expression, input, expected, otherInput, otherExpected) => {
    const otherPath = 'rules/allocation.ts', operation = 'allocation';
    const original = { [otherPath]: 'export function allocation(row: any): any { return ' + expression + '; }' };
    const observed = { operation, input, expected, stack: 'Error\n at rules/allocation.ts:1:5' };
    const context = await createLocalizer().diagnose({ sources: original, incident: observed, sha: 'revision', mode: 'stack' });
    const proposal = await proposeRepair(context);
    expect(proposal.edits).toHaveLength(1);
    const amended = { [otherPath]: proposal.edits[0].content };
    expect(executeCase(amended, { operation, input: otherInput, expected: otherExpected })).toEqual(otherExpected);
  });

  it('matches the optional-chain short circuit of compiled TypeScript', () => {
    const paths = { [path]: sources[path].replace('row.crates - row.litres', 'row.bin?.area.code') };
    expect(evaluate(paths, operation, { bin: null })).toBeUndefined();
    expect(() => evaluate(paths, operation, { bin: { area: null } })).toThrow(TypeError);
    expect(evaluate(paths, operation, { bin: { area: { code: 'W' } } })).toBe('W');
  });

  it('normalizes mixed decimal units while preserving the other term', async () => {
    const path = 'rules/fill.ts', operation = 'fillMillilitres';
    const sources = { [path]: 'export function fillMillilitres(row: any): any { return row.tankLitres + row.marginMl; }' };
    const incident = { operation, input: { tankLitres: 3, marginMl: 17 }, expected: 3017, stack: 'Error\n at rules/fill.ts:1:5' };
    const context = await createLocalizer().diagnose({ sources, incident, sha: 'unit-conversion', mode: 'stack' });
    const { edits } = await proposeRepair(context);
    expect(edits).toHaveLength(1);
    const candidate = { [path]: edits[0].content };
    expect(executeCase(candidate, { operation, input: { tankLitres: 0.75, marginMl: 19 }, expected: 769 })).toBe(769);
    expect(executeCase(candidate, { operation, input: { tankLitres: 0, marginMl: 4 }, expected: 4 })).toBe(4);
  });

  it('records the true generator when the hybrid provider completes offline', async () => {
    const context = await createLocalizer().diagnose({ sources, incident, sha: 'new-source', mode: 'stack' });
    const network = vi.spyOn(globalThis, 'fetch');
    try {
      const result = await proposeRepair(context, { provider: 'hybrid' });
      expect(result).toMatchObject({ provider: 'hybrid', repairSource: 'offline', modelAttempts: 0,
        usage: { inputTokens: 0, outputTokens: 0 } });
      expect(network).not.toHaveBeenCalled();
    } finally { network.mockRestore(); }
  });

  it('preserves measured usage and author when a model-first run falls back to source search', async () => {
    const context = await createLocalizer().diagnose({ sources, incident, sha: 'independent', mode: 'stack' });
    let expression = 'row.crates + row.litres';
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, req) => {
      if (url.endsWith('/api/show')) return Response.json({});
      const body = JSON.parse(req.body);
      const { operation, input, expected } = JSON.parse(body.messages[1].content).observation;
      const value = { rootCause: 'Correct the operands.', edits: [{ path, expression }], regression: { operation, input, expected },
        risk: 'low', confidence: 0.81 };
      return Response.json({ done: true, message: { content: JSON.stringify(value) }, prompt_eval_count: 11, eval_count: 7 });
    });
    try {
      const fallback = await proposeRepair(context, { provider: 'hybrid-model-first' });
      expect(fallback).toMatchObject({ repairSource: 'offline', modelAttempts: 2, usage: { inputTokens: 22, outputTokens: 14 } });
      expect(fallback.fallbackReason).toContain('required value');
      expect(fallback.edits).toHaveLength(1);
      expression = 'row.crates * row.litres';
      const inferred = await proposeRepair(context, { provider: 'hybrid-model-first' });
      expect(inferred).toMatchObject({ repairSource: 'ollama', modelAttempts: 1, usage: { inputTokens: 11, outputTokens: 7 } });
      expect(inferred.fallbackReason).toBeUndefined();
    } finally { network.mockRestore(); }
  });

  it('uses a verified prior repair only with matching source and operation', async () => {
    const localizer = createLocalizer();
    const diagnose = (memory, mode = 'memory') => localizer.diagnose({ sources, sha: 'source-a', incident, mode, memory });
    const first = await proposeRepair(await diagnose([]));
    const record = { operation, sha: 'source-a', incidentId: 'past', rootCause: first.rootCause, edits: first.edits };
    const replay = await proposeRepair(await diagnose([record]));
    expect(replay.memoryHit).toBe(true);
    expect(replay.attempts).toBe(1);
    expect((await diagnose([record], 'dependency')).memory).toEqual([]);
    const stale = { ...record, edits: [{ ...record.edits[0], before: 'different source' }] };
    expect((await diagnose([stale])).memory).toEqual([]);
  });

  it('keeps the evaluator labels out of the diagnostic context', async () => {
    const context = await createLocalizer().diagnose({ sources, sha: 'locked', mode: 'dependency',
      incident: { ...incident, control: 'should be private', expectedPaths: [path], scenarioId: 'private fixture' } });
    expect(Object.keys(context.incident).sort()).toEqual(['expected', 'input', 'operation', 'stack']);
    expect(JSON.stringify(context)).not.toContain('private fixture');
  });

  it('binds an expression-only reply to the original capture and creates its independent regression', async () => {
    const context = await createLocalizer().diagnose({ sources, sha: 'isolated', mode: 'stack', incident });
    const { operation, input, expected } = incident;
    let proposedExpression = 'row.crates * row.litres';
    let bindingMatches = true;
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, request) => {
      if (url.endsWith('/api/show')) return Response.json({ details: { family: 'test' } });
      const body = JSON.parse(request.body);
      const payload = JSON.parse(body.messages[1].content);
      expect(body.format.required).toEqual(['captureId', 'expression']);
      expect(body.format.properties.captureId.enum).toEqual([payload.captureId]);
      expect(payload.allowedFiles).toEqual([path]);
      expect(body.tools).toBeUndefined();
      const reply = { captureId: bindingMatches ? payload.captureId : 'wrong-capture', expression: proposedExpression };
      return Response.json({ done: true, message: { content: JSON.stringify(reply) }, prompt_eval_count: 18, eval_count: 9 });
    });
    try {
      const propose = () => proposeRepair(context, { provider: 'ollama-keyed' });
      const result = await propose();
      expect(result.edits).toEqual([{ path, before: sources[path], content: sources[path].replace(' - ', ' * ') }]);
      expect(result).toMatchObject({ regressionSource: 'captured-contract', confidence: null, risk: 'unknown',
        regression: { operation, input, expected } });
      bindingMatches = false;
      expect((await propose()).edits).toEqual([]);
      bindingMatches = true;
      proposedExpression += '; return 0';
      expect((await propose()).edits).toEqual([]);
    } finally { mock.mockRestore(); }
  });

  it('rejects side effects and unresolved dependencies at the language gate', () => {
    const sideEffect = sources[path].replace('return row.crates - row.litres;', 'row.litres = 1; return row.litres;');
    expect(() => validateSources({ [path]: sideEffect })).toThrow();
    expect(() => validateSources({ [path]: "import { weight } from './weight.js';\n" + sources[path] })).toThrow();
  });

  it('rejects a mismatched model-authored assertion in the default protocol', async () => {
    const context = await createLocalizer().diagnose({ sources, sha: 'original', mode: 'stack', incident });
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (url.endsWith('/api/show')) return Response.json({});
      const reply = { rootCause: 'Change calculation.', edits: [{ path, expression: 'row.crates * row.litres' }],
        regression: { operation, input: incident.input, expected: 20 }, confidence: 1, risk: 'low' };
      return Response.json({ done: true, message: { content: JSON.stringify(reply) } });
    });
    try {
      const result = await proposeRepair(context, { provider: 'ollama' });
      expect(result).toMatchObject({ provider: 'ollama', edits: [], rootCause: 'Regression assertion differs from capture' });
    } finally { network.mockRestore(); }
  });

  it('restricts a multi-function capture to reachable files and preserves both model edits', async () => {
    const source = {
      'rules/width.ts': "import { span } from './span.js';\nexport function width(row: any): any { return span(row) + row.trim; }",
      'rules/span.ts': 'export function span(row: any): any { return row.count + row.depth; }',
    };
    const observation = { operation: 'width', input: { count: 6, depth: 9, trim: 4 }, expected: 50, stack: 'Error\n at rules/width.ts:2:10' };
    const context = await createLocalizer().diagnose({ sources: source, sha: 'compound', incident: observation, mode: 'dependency' });
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, req) => {
      if (url.endsWith('/api/show')) return Response.json({});
      const body = JSON.parse(req.body), payload = JSON.parse(body.messages[1].content);
      expect(body.format.properties.edits.items.properties.path.enum.sort()).toEqual(Object.keys(source).sort());
      const value = { captureId: payload.captureId, edits: [
        { path: 'rules/width.ts', expression: 'span(row) - row.trim' }, { path: 'rules/span.ts', expression: 'row.count * row.depth' },
      ] };
      return Response.json({ done: true, message: { content: JSON.stringify(value) }, prompt_eval_count: 12, eval_count: 6 });
    });
    try {
      const result = await proposeRepair(context, { provider: 'ollama-keyed' });
      expect(result.edits).toHaveLength(2);
      expect(executeCase(Object.fromEntries(result.edits.map(e => [e.path, e.content])), result.regression)).toBe(50);
    } finally { network.mockRestore(); }
  });

  it('uses one bounded model revision and counts tokens from both rounds', async () => {
    const context = await createLocalizer().diagnose({ sources, sha: 'trial', mode: 'stack', incident });
    let rounds = 0;
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, request) => {
      if (url.endsWith('/api/show')) return Response.json({ details: { family: 'test' } });
      const body = JSON.parse(request.body), payload = JSON.parse(body.messages[1].content);
      if (rounds === 1) {
        expect(payload.previousAttempt.actual).toEqual({ kind: 'value', value: 20 });
        expect(body.tools).toBeUndefined();
      }
      const expression = rounds++ === 0 ? 'row.crates + row.litres' : 'row.crates * row.litres';
      const { operation, input, expected } = payload.observation;
      expect(body.format.required).toEqual(['rootCause', 'edits', 'regression', 'confidence', 'risk']);
      expect(payload.captureId).toBeUndefined();
      const reply = { rootCause: 'Correct the expression.', edits: [{ path, expression }], regression: { operation, input, expected },
        confidence: 0.84, risk: 'low' };
      return Response.json({ done: true, message: { content: JSON.stringify(reply) }, prompt_eval_count: 14, eval_count: 7 });
    });
    try {
      const result = await proposeRepair(context, { provider: 'ollama' });
      expect(result).toMatchObject({ modelAttempts: 2, repairSource: 'ollama', regressionSource: 'model-assertion',
        modelProtocol: 'assertion-v1', confidence: 0.84, usage: { inputTokens: 28, outputTokens: 14 } });
      expect(result.replayAttempts.map(attempt => attempt.status)).toEqual(['rejected', 'matched']);
      expect(result.edits).toHaveLength(1);
    } finally { network.mockRestore(); }
  });

  it('keeps the grammar closed and gives a targeted syntax hint only in the keyed experiment', async () => {
    const context = await createLocalizer().diagnose({ sources, sha: 'trial', mode: 'stack', incident });
    let rounds = 0;
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, request) => {
      if (url.endsWith('/api/show')) return Response.json({});
      const body = JSON.parse(request.body), payload = JSON.parse(body.messages[1].content);
      expect(payload.inputFields).toEqual(['row.crates', 'row.litres']);
      if (rounds > 0) expect(payload.previousAttempt.hint).toContain('Every field must start with row.');
      const expression = rounds++ === 0 ? 'crates * litres' : 'row.crates * row.litres';
      return Response.json({ done: true, message: { content: JSON.stringify({ captureId: payload.captureId, expression }) } });
    });
    try {
      const result = await proposeRepair(context, { provider: 'ollama-keyed' });
      expect(result).toMatchObject({ provider: 'ollama-keyed', modelProtocol: 'capture-v2-qualified', modelAttempts: 2 });
      expect(result.edits[0].content).toContain('row.crates * row.litres');
    } finally { network.mockRestore(); }
  });

  it('ranks a TypeScript method with its class and static dependency, while preserving the execution boundary', async () => {
    const source = [
      "import { rate } from './rate.js';",
      'export class Shipping {',
      '  estimate(units: number) {',
      '    return rate(units);',
      '  }',
      '  origin() { return "West"; }',
      '}',
    ].join('\n');
    const ordinary = { 'business/shipping.ts': source, 'business/rate.ts': 'export const rate = (units: number) => units * 2;' };
    const diagnostic = await createLocalizer().diagnose({ sha: 'diagnostic-only', sources: ordinary, mode: 'dependency',
      incident: { operation: 'Shipping.estimate', input: { units: 4 }, expected: 8, stack: 'Error\n at business/shipping.ts:4:5' } });
    expect(diagnostic.ranked[0]).toMatchObject({ symbol: 'Shipping.estimate', kind: 'method', stack: true, editable: false });
    expect(diagnostic.ranked).toContainEqual(expect.objectContaining({ symbol: 'Shipping', kind: 'class', stack: true }));
    expect(diagnostic.ranked).toContainEqual(expect.objectContaining({ symbol: 'rate', kind: 'function', dependency: true }));
    expect((await proposeRepair(diagnostic)).edits).toEqual([]);
    expect(() => validateSources(ordinary)).toThrow();
  });
});

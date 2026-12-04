import { describe, expect, it, vi } from 'vitest';
import { createLocalizer, executeCase, proposeRepair, validateSources } from './index.mjs';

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

  it('replaces only the parsed expression from a model proposal and checks the captured regression', async () => {
    const context = await createLocalizer().diagnose({ sources, sha: 'isolated', mode: 'stack', incident });
    const { operation, input, expected } = incident;
    let proposedExpression = 'row.crates * row.litres';
    let proposedExpected = expected;
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, request) => {
      if (url.endsWith('/api/show')) return Response.json({ details: { family: 'test' } });
      const body = JSON.parse(request.body);
      expect(body.format.properties.edits.items.properties.path.enum).toEqual([path]);
      expect(body.format.properties.regression.properties.input.properties.crates.type).toBe('number');
      expect(body.tools).toBeUndefined();
      const reply = { edits: [{ path, expression: proposedExpression }], regression: { operation, input, expected: proposedExpected },
        rootCause: 'Incorrect volume calculation', confidence: 0.91, risk: 'low' };
      return Response.json({ done: true, message: { content: JSON.stringify(reply) }, prompt_eval_count: 18, eval_count: 9 });
    });
    try {
      const propose = () => proposeRepair(context, { provider: 'ollama' });
      const result = await propose();
      expect(result.edits).toEqual([{ path, before: sources[path], content: sources[path].replace(' - ', ' * ') }]);
      proposedExpected = expected + 1;
      expect((await propose()).edits).toEqual([]);
      proposedExpected = expected;
      proposedExpression += '; return 0';
      expect((await propose()).edits).toEqual([]);
    } finally { mock.mockRestore(); }
  });

  it('rejects side effects and unresolved dependencies at the language gate', () => {
    const sideEffect = sources[path].replace('return row.crates - row.litres;', 'row.litres = 1; return row.litres;');
    expect(() => validateSources({ [path]: sideEffect })).toThrow();
    expect(() => validateSources({ [path]: "import { weight } from './weight.js';\n" + sources[path] })).toThrow();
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

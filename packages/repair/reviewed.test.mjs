import { describe, expect, it, vi } from 'vitest';
import { createLocalizer, executeCase, proposeRepair } from './index.mjs';

const path = 'rules/pallets.ts';
const operation = 'scheduledPallets';
const sources = { [path]: 'export function scheduledPallets(row: any): any { return row.totalPallets; }' };
const incident = { operation, input: { totalPallets: 31, cancelledPallets: 7, plannedPallets: 7 }, expected: 7,
  stack: 'Error\n at rules/pallets.ts:1:5' };
const diagnose = () => createLocalizer().diagnose({ sources, incident, sha: 'arbitration-test', mode: 'stack' });

describe('model review of generated candidates', () => {
  it('honors a model choice between distinct matching candidates and preserves authorship', async () => {
    const ctx = await diagnose();
    const first = await proposeRepair(ctx);
    expect(first.edits[0].content).toContain('return row.cancelledPallets');
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, req) => {
      if (url.endsWith('/api/show')) return Response.json({});
      const body = JSON.parse(req.body), data = JSON.parse(body.messages[1].content);
      expect(body.tools).toBeUndefined();
      expect(data.options.length).toBeGreaterThan(1);
      expect(Object.keys(data)).toEqual(['operation', 'variations', 'options']);
      expect(data.variations.length).toBeGreaterThan(0);
      const selected = data.options.find(option => option.changes[0].after === 'row.plannedPallets');
      return Response.json({ done: true, message: { content: JSON.stringify({ choice: selected.id, reason: 'Scheduled work uses the planned count.' }) },
        prompt_eval_count: 43, eval_count: 10 });
    });
    try {
      const chosen = await proposeRepair(ctx, { provider: 'hybrid-reviewed' });
      expect(chosen).toMatchObject({ repairSource: 'offline', decisionSource: 'ollama', modelAttempts: 1,
        selection: { status: 'selected' }, usage: { inputTokens: 43, outputTokens: 10 } });
      expect(chosen.edits[0].content).not.toBe(first.edits[0].content);
      expect(executeCase({ [path]: chosen.edits[0].content }, { operation,
        input: { totalPallets: 25, cancelledPallets: 1, plannedPallets: 9 }, expected: 9 })).toBe(9);
    } finally { network.mockRestore(); }
  });

  it.each([
    [{ choice: 'review', reason: 'Need business clarification.' }, 'abstained'],
    [{ choice: 'unlisted', reason: 'Try a different candidate.' }, 'unavailable'],
    [{ choice: 'A', expression: '7', reason: 'Change the source.' }, 'unavailable'],
  ])('returns no patch on an abstention or invalid review', async (reply, status) => {
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => url.endsWith('/api/show') ? Response.json({}) :
      Response.json({ done: true, message: { content: JSON.stringify(reply) }, prompt_eval_count: 20, eval_count: 8 }));
    try {
      const result = await proposeRepair(await diagnose(), { provider: 'hybrid-reviewed' });
      expect(result).toMatchObject({ edits: [], selection: { status, selected: null } });
    } finally { network.mockRestore(); }
  });

  it('uses only an explicitly configured numeric loopback port', async () => {
    const requests = [];
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      requests.push(url);
      if (url.endsWith('/api/show')) return Response.json({});
      return Response.json({ done: true, message: { content: JSON.stringify({ reason: 'Need policy evidence.', choice: 'review' }) } });
    });
    try {
      const ctx = await diagnose();
      await proposeRepair(ctx, { provider: 'hybrid-reviewed', modelPort: 11439 });
      expect(requests).toEqual(['http://127.0.0.1:11439/api/show', 'http://127.0.0.1:11439/api/chat']);
      const rejected = await proposeRepair(ctx, { provider: 'ollama', modelPort: 'http://other.example' });
      expect(rejected).toMatchObject({ rootCause: 'Invalid local model port', edits: [] });
      expect(requests).toHaveLength(2);
    } finally { network.mockRestore(); }
  });
});

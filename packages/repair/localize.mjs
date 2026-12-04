import { createHash } from 'node:crypto';
import { hitsFrame, indexSymbols, symbolKey } from './symbols.mjs';

// Small deterministic embedding for offline operation. Expand domain terms to
// concepts, then hash words into a fixed vector. A provider can replace embed().
const concepts = [
  ['amount', 'cents', 'price', 'cost', 'total', 'invoice', 'quote', 'value'],
  ['shipment', 'carrier', 'freight', 'dispatch', 'shipping', 'load'],
  ['count', 'quantity', 'units', 'inventory', 'stock', 'available'],
  ['owner', 'staff', 'account', 'desk', 'assign', 'manager'],
  ['order', 'estimate', 'consolidated', 'merchandise', 'handling'],
  ['warehouse', 'location', 'bin', 'bins', 'manifest'],
];
export const lexicalEmbedding = {
  name: 'hashed-business-concepts/1',
  embed(text) {
    const vector = new Float64Array(512);
    const words = text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]{2,}/g) || [];
    for (const word of words) {
      if (['row', 'return', 'export', 'function', 'any', 'from', 'business', 'contract', 'failed'].includes(word)) continue;
      const bucket = createHash('sha256').update(word).digest().readUInt16BE(0) % 500;
      vector[bucket] += 1;
      concepts.forEach((group, index) => { if (group.includes(word)) vector[500 + index] += 0.9; });
    }
    return vector;
  },
};

function similarity(a, b) {
  if (a.length !== b.length) throw new Error('Embedding dimensions differ');
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] ** 2;
    normB += b[i] ** 2;
  }
  return dot / (Math.sqrt(normA * normB) || 1);
}

function inputFields(value) {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => [key, ...inputFields(child)]);
}

export function createLocalizer({ embedding = lexicalEmbedding } = {}) {
  const versions = new Map();
  return {
    async diagnose({ sources, sha, incident, mode = 'dependency', memory = [], contractIntent }) {
      if (!['stack', 'semantic', 'dependency', 'memory'].includes(mode)) throw new Error('Unknown diagnostic mode');
      const { operation, input, expected } = incident;
      const stack = String(incident.stack || '').slice(0, 1800).replaceAll('\\', '/');
      const version = sha + ':' + createHash('sha256').update(JSON.stringify(sources)).digest('hex');
      let index = versions.get(version);
      if (!index) {
        const paths = new Set(Object.keys(sources));
        index = { units: Object.entries(sources).flatMap(([path, source]) => indexSymbols(path, source, paths)), vectors: new Map() };
        if (versions.size >= 12) versions.delete(versions.keys().next().value);
        versions.set(version, index);
      }
      const named = new Set(index.units.filter(unit => hitsFrame(unit, stack)).map(symbolKey));
      const dependencies = new Set();
      if (mode === 'dependency' || mode === 'memory') {
        const visit = (unit, depth) => {
          if (!unit || depth > 2) return;
          for (const child of unit.links) {
            const key = symbolKey(child);
            if (dependencies.has(key)) continue;
            dependencies.add(key);
            visit(index.units.find(item => symbolKey(item) === key), depth + 1);
          }
        };
        index.units.filter(unit => named.has(symbolKey(unit))).forEach(unit => visit(unit, 0));
      }
      let query;
      if (mode !== 'stack') {
        query = await embedding.embed([operation, ...inputFields(input), stack.split('\n')[0]].join(' '));
        for (const unit of index.units) {
          const key = symbolKey(unit);
          if (!index.vectors.has(key)) index.vectors.set(key, await embedding.embed(unit.path + ' ' + unit.source));
        }
      }
      const ranked = index.units.map(unit => {
        const key = symbolKey(unit), stackHit = named.has(key), dep = dependencies.has(key);
        const sim = query ? similarity(query, index.vectors.get(key)) : 0;
        return { path: unit.path, symbol: unit.symbol, kind: unit.kind, editable: unit.editable,
          startLine: unit.startLine, endLine: unit.endLine, stack: stackHit, dependency: dep, similarity: sim,
          score: (stackHit ? (unit.kind === 'class' ? 0.8 : 1) : 0) + (dep ? 0.72 : 0) + 0.38 * sim, source: unit.source };
      }).filter(file => file.score > 0).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
        .slice(0, mode === 'stack' ? 4 : mode === 'semantic' ? 2 : 5);
      const history = mode === 'memory' ? memory.filter(item => item.operation === operation &&
        typeof item.incidentId === 'string' && Array.isArray(item.edits) && item.edits.length > 0 &&
        item.edits.every(edit => ranked.some(file => file.path === edit.path && file.source === edit.before)))
        .slice(0, 3).map(({ incidentId, sha, rootCause, edits }) => ({ incidentId, sha, rootCause, edits })) : [];
      return { sha, mode, incident: { operation, input, expected, stack }, ranked, memory: history,
        ...(typeof contractIntent === 'string' && contractIntent.trim() ? { contractIntent: contractIntent.trim().slice(0, 400) } : {}),
        embedding: mode === 'stack' ? null : embedding.name };
    },
  };
}

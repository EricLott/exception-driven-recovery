import ts from 'typescript';
import { executeCase, parseUnit } from './language.mjs';

function pathsIn(value, prefix = 'row', depth = 0) {
  if (depth > 6 || !value || typeof value !== 'object') return [];
  return Object.entries(value).slice(0, 30).flatMap(([key, child]) => {
    if (!/^(?:[A-Za-z]\w*|\d{1,4})$/.test(key) || key in Object.prototype || key === 'prototype') return [];
    const expr = prefix + (/^\d+$/.test(key) ? '[' + key + ']' : '.' + key);
    return [{ expr, value: child }, ...pathsIn(child, expr, depth + 1)];
  }).slice(0, 90);
}

function memberChain(node) {
  if (ts.isIdentifier(node)) return node.text === 'row' ? [] : null;
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return null;
  const parents = memberChain(node.expression);
  if (!parents) return null;
  const element = ts.isElementAccessExpression(node);
  const key = element ? node.argumentExpression.text : node.name.text;
  return [...parents, { key, suffix: element ? '[' + node.argumentExpression.getText() + ']' : '.' + key, element }];
}

function memberMutations(node, input, fields) {
  const chain = memberChain(node);
  if (!chain?.length) return [];
  let protectedPath = 'row', value = input, missing = false;
  for (const part of chain) {
    if (value == null && !missing) {
      protectedPath += part.element ? '?.' : '?';
      missing = true;
    }
    protectedPath += part.suffix;
    value = value == null || !Object.hasOwn(Object(value), part.key) ? undefined : value[part.key];
  }
  if (value == null) {
    return fields.filter(item => item.value != null && typeof item.value !== 'object')
      .map(item => ({ replacement: '(' + protectedPath + ' ?? ' + item.expr + ')',
        reason: 'The selected field can be absent. Read the available fallback field ' + item.expr + '.' }));
  }
  return fields.filter(item => typeof item.value === typeof value && item.expr !== protectedPath)
    .map(item => ({ replacement: item.expr, reason: 'The rule reads the wrong input field for this contract.' }));
}

const operators = {
  '+': ['*', '-', '/'], '-': ['+', '*', '/'], '*': ['+', '-', '/'], '/': ['*', '-', '+'],
  '>': ['>=', '<', '<='], '<': ['<=', '>', '>='], '>=': ['>', '<=', '<'], '<=': ['<', '>=', '>'],
  '===': ['!=='], '!==': ['==='], '||': ['??'], '??': ['||'],
};

function mutations(file, input) {
  const unit = parseUnit(file.path, file.source), variants = [], fields = pathsIn(input);
  function replace(node, replacement, reason) {
    const start = node.getStart(unit.file);
    variants.push({
      path: file.path, before: file.source, content: file.source.slice(0, start) + replacement + file.source.slice(node.end),
      reason,
    });
  }
  function visit(node) {
    if (ts.isBinaryExpression(node)) {
      const old = node.operatorToken.getText(unit.file);
      for (const op of operators[old] || []) {
        replace(node.operatorToken, op, 'Operator ' + old + ' in ' + file.symbol + ' violates the observed business contract. Use ' + op + '.');
      }
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      for (const mutation of memberMutations(node, input, fields)) replace(node, mutation.replacement, mutation.reason);
    }
    ts.forEachChild(node, visit);
  }
  visit(unit.expr);
  return variants;
}

export function emptyProposal(context, provider, rootCause, usage) {
  const { operation, input, expected } = context.incident;
  return { provider, edits: [], regression: { operation, input, expected }, rootCause, evidence: [],
    confidence: 0, risk: 'unknown', memoriesProvided: context.memory.length,
    memoryHit: provider === 'offline' ? false : null, memoryMatchIncidentId: null, usage };
}

export function offlineProposal(context) {
  const result = emptyProposal(context, 'offline', 'No bounded edit satisfied the observed business contract.',
    { inputTokens: 0, outputTokens: 0, estimatedCost: 0 });
  const contents = Object.fromEntries(context.ranked.filter(file => file.editable !== false).map(file => [file.path, file.source]));
  let attempts = 0;
  function solves(edits) {
    attempts++;
    if (!edits.length || edits.some(edit => contents[edit.path] !== edit.before)) return false;
    const candidate = { ...contents, ...Object.fromEntries(edits.map(edit => [edit.path, edit.content])) };
    try { executeCase(candidate, result.regression, true); return true; } catch { return false; }
  }
  function finish(edits, cause, memoryId) {
    return { ...result, edits: edits.map(({ path, before, content }) => ({ path, before, content })),
      rootCause: cause, evidence: ['Observed contract reproduced on original source.',
        'Proposed source passes the captured input in the expression interpreter.',
        ...(memoryId ? ['Matched validated incident ' + memoryId + '.'] : [])],
      confidence: 0.8, risk: edits.length > 1 ? 'moderate' : 'low', memoryHit: !!memoryId,
      memoryMatchIncidentId: memoryId ?? null, attempts };
  }
  try {
    executeCase(contents, result.regression, true);
    return { ...result, rootCause: 'The candidate source already satisfies the captured contract.', attempts };
  } catch (error) {
    if (error.message === 'Source context is incomplete') return { ...result, rootCause: error.message, attempts };
  }
  for (const past of context.memory) {
    if (solves(past.edits)) return finish(past.edits, past.rootCause, past.incidentId);
  }
  // Prioritize edits in the failed call graph. A ranked semantic neighbor with
  // no execution path to this operation cannot change the observation.
  const reachable = new Set();
  function trace(symbol) {
    const file = context.ranked.find(item => item.symbol === symbol && item.editable !== false);
    if (!file || reachable.has(file.path)) return;
    reachable.add(file.path);
    for (const child of parseUnit(file.path, file.source).imports.values()) trace(child.symbol);
  }
  trace(context.incident.operation);
  const alternatives = context.ranked.filter(file => reachable.has(file.path)).map(file => mutations(file, result.regression.input));
  for (const edit of alternatives.flat()) if (solves([edit])) return finish([edit], edit.reason);
  for (let i = 0; i < alternatives.length; i++) {
    for (let j = i + 1; j < alternatives.length; j++) {
      for (const a of alternatives[i]) for (const b of alternatives[j]) {
        if (attempts >= 4096) return { ...result, attempts };
        if (solves([a, b])) return finish([a, b], a.reason + ' ' + b.reason);
      }
    }
  }
  return { ...result, attempts };
}

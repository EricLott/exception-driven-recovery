import ts from 'typescript';
import { evaluate, executeCase, parseUnit } from './language.mjs';

function pathsIn(input) {
  const fields = [];
  function visit(value, prefix, depth) {
    if (depth > 6 || !value || typeof value !== 'object') return;
    for (const key of Object.keys(value).slice(0, 30)) {
      if (fields.length >= 90) break;
      if (!/^(?:[A-Za-z]\w*|\d{1,4})$/.test(key) || key in Object.prototype || key === 'prototype') continue;
      const expr = prefix + (/^\d+$/.test(key) ? '[' + key + ']' : '.' + key);
      const child = value[key];
      fields.push({ expr, value: child });
      visit(child, expr, depth + 1);
    }
  }
  visit(input, 'row', 0);
  return fields;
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
  '===': ['!=='], '!==': ['==='], '||': ['??', '&&'], '??': ['||'], '&&': ['||'],
};

const arithmetic = new Set(['+', '-', '*', '/']);
// Fixed unit conversions only. Never fit an arbitrary constant to one output.
const decimalScales = [10, 100, 1000, 10000, 1000000];

function mutations(file, input) {
  const unit = parseUnit(file.path, file.source), variants = [], fields = pathsIn(input), referenced = new Set();
  const structural = [], extended = [], substitutions = [], conversions = [], composable = [];
  function replace(node, replacement, reason, group = variants, combine = false) {
    if (group.length >= 384) return;
    const start = node.getStart(unit.file);
    const edit = {
      path: file.path, before: file.source, content: file.source.slice(0, start) + replacement + file.source.slice(node.end),
      reason,
    };
    group.push(edit);
    if (combine) composable.push({ start, end: node.end, replacement, reason });
  }
  function visit(node) {
    const source = node.getText(unit.file);
    const numericField = fields.some(field => field.expr === source && typeof field.value === 'number');
    const numericOperation = ts.isBinaryExpression(node) && arithmetic.has(node.operatorToken.getText(unit.file));
    if (numericField || numericOperation) {
      for (const factor of decimalScales) for (const operator of ['*', '/']) {
        replace(node, '((' + source + ') ' + operator + ' ' + factor + ')',
          'The numeric term requires a decimal unit conversion.', conversions);
      }
    }
    if (ts.isBinaryExpression(node)) {
      const old = node.operatorToken.getText(unit.file);
      if ((old === '*' || old === '/') && ts.isNumericLiteral(node.right) &&
          [1, ...decimalScales].includes(Number(node.right.text))) {
        for (const factor of [1, ...decimalScales]) {
          if (factor !== Number(node.right.text)) replace(node.right, String(factor),
            'The existing decimal conversion factor does not match the observed units.', structural);
        }
      }
      for (const op of operators[old] || []) {
        replace(node.operatorToken, op, 'Operator ' + old + ' in ' + file.symbol + ' violates the observed business contract. Use ' + op + '.', variants, true);
      }
      const left = node.left.getText(unit.file), right = node.right.getText(unit.file);
      if (old === '-' || old === '/') {
        replace(node, '((' + right + ') ' + old + ' (' + left + '))', 'The calculation uses its operands in reverse order.', structural);
      }
      // Explore the alternative grouping of the existing operands. Adding outer
      // parentheses keeps the surrounding expression independent of this edit.
      if (arithmetic.has(old) && ts.isBinaryExpression(node.right) && arithmetic.has(node.right.operatorToken.getText())) {
        const child = node.right;
        const expr = '((' + left + ' ' + old + ' ' + child.left.getText() + ') ' + child.operatorToken.getText() + ' (' + child.right.getText() + '))';
        replace(node, expr, 'The arithmetic groups the existing operands in the wrong order.', structural);
      }
      if (arithmetic.has(old) && ts.isBinaryExpression(node.left) && arithmetic.has(node.left.operatorToken.getText())) {
        const child = node.left;
        const expr = '((' + child.left.getText() + ') ' + child.operatorToken.getText() + ' (' + child.right.getText() + ' ' + old + ' ' + right + '))';
        replace(node, expr, 'The arithmetic groups the existing operands in the wrong order.', structural);
      }
    }
    if (ts.isConditionalExpression(node)) {
      const expr = '((' + node.condition.getText() + ') ? (' + node.whenFalse.getText() + ') : (' + node.whenTrue.getText() + '))';
      replace(node, expr, 'The two outcomes of the existing condition are reversed.', structural);
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      referenced.add(node.getText(unit.file));
      for (const mutation of memberMutations(node, input, fields)) replace(node, mutation.replacement, mutation.reason, substitutions);
    }
    ts.forEachChild(node, visit);
  }
  visit(unit.expr);
  if ([...referenced].some(expr => fields.some(item => item.expr === expr && typeof item.value === 'number'))) {
    const current = unit.expr.getText(unit.file);
    for (const field of fields.filter(item => typeof item.value === 'number' && !referenced.has(item.expr))) {
      for (const op of arithmetic) {
        replace(unit.expr, '(' + current + ') ' + op + ' ' + field.expr,
          'The calculation omits the input field ' + field.expr + '.', extended);
      }
    }
  }
  return { variants, structural, substitutions, extended, conversions, composable, file };
}

export function emptyProposal(context, provider, rootCause, usage) {
  const { operation, input, expected } = context.incident;
  return { provider, edits: [], regression: { operation, input, expected }, rootCause, evidence: [],
    confidence: 0, risk: 'unknown', memoriesProvided: context.memory.length,
    memoryHit: provider === 'offline' ? false : null, memoryMatchIncidentId: null, usage };
}

// Change one observed primitive at a time. These unlabeled probes distinguish
// candidate behavior. They provide no expected answers or correctness evidence.
function variationInputs(input) {
  const probes = [];
  function visit(value, path) {
    if (probes.length >= 12 || path.length > 5) return;
    if (value && typeof value === 'object') {
      for (const key of Object.keys(value).slice(0, 12)) {
        if (key in Object.prototype || key === 'prototype') continue;
        visit(value[key], [...path, key]);
      }
      return;
    }
    if (!path.length || !['number', 'boolean', 'string'].includes(typeof value)) return;
    const variant = structuredClone(input);
    let parent = variant;
    for (const part of path.slice(0, -1)) parent = parent[part];
    parent[path.at(-1)] = typeof value === 'boolean' ? !value : typeof value === 'string' ? value + '_alt' : value + 1;
    probes.push({ field: path.join('.'), input: variant });
  }
  visit(input, []);
  return probes;
}

function probeResults(sources, operation, probes) {
  return probes.map(({ input }) => {
    try {
      const value = evaluate(sources, operation, input, true);
      return [typeof value, Number.isFinite(value) || typeof value !== 'number' ? value : String(value)];
    } catch (error) { return ['exception', error.name, error.message]; }
  });
}

export function offlineCandidates(context, limit = 1) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 4) throw new Error('Candidate limit must be between 1 and 4');
  const result = emptyProposal(context, 'offline', 'No bounded edit satisfied the observed business contract.',
    { inputTokens: 0, outputTokens: 0, estimatedCost: 0 });
  result.repairSource = 'offline';
  const contents = Object.fromEntries(context.ranked.filter(file => file.editable !== false).map(file => [file.path, file.source]));
  let attempts = 0, budget = 4096;
  const candidates = [], seen = new Set(), responses = [];
  const probes = limit > 1 ? variationInputs(result.regression.input) : [];
  function collect(edits, cause, memoryId) {
    attempts++;
    if (!edits.length || edits.some(edit => contents[edit.path] !== edit.before)) return false;
    const candidate = { ...contents, ...Object.fromEntries(edits.map(edit => [edit.path, edit.content])) };
    try { executeCase(candidate, result.regression, true); } catch { return false; }
    if (limit > 1) {
      const signature = probeResults(candidate, result.regression.operation, probes);
      const key = JSON.stringify(signature);
      if (seen.has(key)) return false;
      seen.add(key);
      responses.push(signature);
      if (!candidates.length) budget = Math.min(4096, attempts + 256);
    }
    candidates.push({ ...result, edits: edits.map(({ path, before, content }) => ({ path, before, content })),
      rootCause: cause, evidence: ['Observed contract reproduced on original source.',
        'Proposed source passes the captured input in the expression interpreter.',
        ...(memoryId ? ['Matched validated incident ' + memoryId + '.'] : [])],
      confidence: 0.8, risk: edits.length > 1 ? 'moderate' : 'low', memoryHit: !!memoryId,
      memoryMatchIncidentId: memoryId ?? null, attempts });
    return candidates.length === limit;
  }
  const report = () => ({ candidates, attempts, variedFields: probes.map(p => p.field), responses,
    result: candidates[0] || { ...result, attempts } });
  try {
    executeCase(contents, result.regression, true);
    result.rootCause = 'The candidate source already satisfies the captured contract.';
    return report();
  } catch (error) {
    if (error.message === 'Source context is incomplete') { result.rootCause = error.message; return report(); }
  }
  for (const past of context.memory) {
    if (collect(past.edits, past.rootCause, past.incidentId)) return report();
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
  for (const group of ['variants', 'structural', 'substitutions', 'extended', 'conversions']) {
    for (const alternative of alternatives) for (const edit of alternative[group]) {
      if (attempts >= budget || collect([edit], edit.reason)) return report();
    }
  }
  for (const { file, composable } of alternatives) {
    for (const first of composable) for (const second of composable) {
      if (first.end > second.start) continue;
      if (attempts >= budget) return report();
      const before = file.source;
      const content = before.slice(0, first.start) + first.replacement + before.slice(first.end, second.start) +
        second.replacement + before.slice(second.end);
      const edit = { path: file.path, before, content };
      if (collect([edit], first.reason + ' ' + second.reason)) return report();
    }
  }
  for (let i = 0; i < alternatives.length; i++) {
    for (let j = i + 1; j < alternatives.length; j++) {
      const left = [...alternatives[i].variants, ...alternatives[i].structural, ...alternatives[i].substitutions];
      const right = [...alternatives[j].variants, ...alternatives[j].structural, ...alternatives[j].substitutions];
      for (const a of left) for (const b of right) {
        if (attempts >= budget || collect([a, b], a.reason + ' ' + b.reason)) return report();
      }
    }
  }
  return report();
}

export function offlineProposal(context) { return offlineCandidates(context).result; }

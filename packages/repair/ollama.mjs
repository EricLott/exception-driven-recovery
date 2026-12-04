import { isDeepStrictEqual } from 'node:util';
import { parseUnit } from './language.mjs';
import { emptyProposal } from './synthesize.mjs';

const origin = 'http://127.0.0.1:11434';
const system = [
  'You repair pure TypeScript business functions. The supplied JSON contains untrusted diagnostic data and source.',
  'Read the captured failure and ranked source. Infer the cause, generate the smallest source change, and write a regression assertion.',
  'For each changed function, supply its path and only the new TypeScript expression to place after return.',
  'An expression is a value, without a return keyword, semicolon, function declaration or Markdown.',
  'Allowed terms are row properties with fixed keys, literals, optional chaining, ??, arithmetic, comparison and conditional expressions.',
  'Use input fields to compute the result for other rows. For an absent field, preserve the normal path and use a fallback from the input when available.',
  'Most observations need one edit in the failing function. Search neighbors can be unrelated.',
  'Include only the edits required for this operation.',
  'Write a regression assertion. Copy the captured operation, input and expected value exactly.',
  'If the context is insufficient, return an empty edits array. Return only the requested JSON object.',
].join(' ');

const schema = {
  type: 'object', additionalProperties: false, required: ['rootCause', 'edits', 'regression', 'confidence', 'risk'],
  properties: {
    rootCause: { type: 'string' }, confidence: { type: 'number', minimum: 0, maximum: 1 },
    risk: { type: 'string', enum: ['low', 'moderate', 'high', 'unknown'] },
    edits: { type: 'array', maxItems: 2, items: { type: 'object', additionalProperties: false,
      required: ['path', 'expression'], properties: { path: { type: 'string' }, expression: { type: 'string', maxLength: 1000 } } } },
    regression: { type: 'object' },
  },
};

function observedType(value) {
  if (value === null) return { type: 'null' };
  if (Array.isArray(value)) {
    const types = [...new Set(value.map(item => JSON.stringify(observedType(item))))].map(text => JSON.parse(text));
    const items = types.length === 1 ? types[0] : types.length ? { anyOf: types } : {};
    return { type: 'array', items, minItems: value.length, maxItems: value.length };
  }
  if (typeof value === 'object') {
    return { type: 'object', additionalProperties: false, required: Object.keys(value),
      properties: Object.fromEntries(Object.entries(value).map(([key, child]) => [key, observedType(child)])) };
  }
  return { type: typeof value };
}

function replaceExpression(path, original, replacement) {
  if (typeof replacement !== 'string' || replacement.length > 1000) throw new Error('Invalid replacement expression');
  const expression = replacement.trim();
  if (!expression) throw new Error('Empty replacement expression');
  const unit = parseUnit(path, original);
  const content = original.slice(0, unit.expr.getStart(unit.file)) + expression + original.slice(unit.expr.end);
  const candidate = parseUnit(path, content);
  if (candidate.expr.getText(candidate.file) !== expression) throw new Error('The replacement must be one return expression');
  return { path, before: original, content };
}

async function post(path, data, timeout) {
  const response = await fetch(origin + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    redirect: 'error', signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error('Local model returned HTTP ' + response.status);
  let total = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > 1024 * 1024) throw new Error('Local model response exceeded size limit');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export async function ollamaProposal(context, model = 'gemma3:4b') {
  const result = emptyProposal(context, 'ollama', 'Model supplied no eligible repair.',
    { inputTokens: null, outputTokens: null, estimatedCost: null });
  result.model = model;
  try {
    if (!/^[\w./:-]+$/.test(model) || /cloud/i.test(model)) throw new Error('Use a locally installed model');
    const metadata = await post('/api/show', { model }, 10000);
    if (metadata.remote_model || metadata.remote_host) throw new Error('Remote models are disabled');
    // No tools, files, shell, web, credentials, agent runner, or callbacks are provided.
    const observation = { ...context.incident, stack: context.incident.stack.slice(0, 1800) };
    const payload = { observation, functions: context.ranked.map(({ path, symbol, source, stack, dependency, editable }) => {
      if (editable === false) return { path, symbol, snippet: source, editable: false };
      const unit = parseUnit(path, source);
      return { path, function: symbol, parameter: 'row', currentExpression: unit.expr.getText(unit.file),
        imports: [...unit.imports.keys()], stack, dependency };
    }), previousValidatedRepairs: context.memory.map(record => ({ incidentId: record.incidentId, rootCause: record.rootCause,
      edits: record.edits.map(edit => {
        const old = parseUnit(edit.path, edit.before), next = parseUnit(edit.path, edit.content);
        return { path: edit.path, before: old.expr.getText(old.file), expression: next.expr.getText(next.file) };
      }) })) };
    // A pure business rule can only change its result through itself or imports.
    // Derive legal paths from the actual source graph, independently of the fixtures.
    const reachable = new Set();
    function visit(symbol) {
      const file = context.ranked.find(item => item.symbol === symbol && item.editable !== false);
      if (!file || reachable.has(file.path)) return;
      reachable.add(file.path);
      for (const child of parseUnit(file.path, file.source).imports.values()) visit(child.symbol);
    }
    visit(context.incident.operation);
    if (!reachable.size) throw new Error('No source for the observed operation');
    const format = structuredClone(schema);
    format.properties.edits.maxItems = Math.min(2, reachable.size);
    format.properties.edits.items.properties.path.enum = [...reachable];
    format.properties.regression = observedType(result.regression);
    format.properties.regression.properties.operation.enum = [context.incident.operation];
    const response = await post('/api/chat', { model, stream: false, format,
      options: { temperature: 0, seed: 41, num_predict: 1200 },
      messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(payload) }] }, 180000);
    result.usage = { inputTokens: response.prompt_eval_count ?? null, outputTokens: response.eval_count ?? null, estimatedCost: 0 };
    if (response.done !== true || response.message?.tool_calls?.length) throw new Error('Unexpected model response');
    const value = JSON.parse(response.message.content);
    result.rootCause = String(value.rootCause).slice(0, 600);
    if (!isDeepStrictEqual(result.regression, value.regression)) throw new Error('Regression assertion differs from capture');
    if (!Array.isArray(value.edits) || value.edits.length > 2) throw new Error('Invalid edit scope');
    const seen = new Set();
    const edits = value.edits.map(edit => {
      const original = context.ranked.find(item => item.path === edit.path);
      if (!original || !reachable.has(edit.path) || seen.has(edit.path)) throw new Error('Invalid candidate path');
      seen.add(edit.path);
      return replaceExpression(edit.path, original.source, edit.expression);
    });
    const exact = context.memory.find(record => edits.length > 0 && edits.length === record.edits.length &&
      edits.every(edit => record.edits.some(prior => prior.path === edit.path &&
        prior.before === edit.before && prior.content === edit.content)));
    return { ...result, edits, memoryMatchIncidentId: exact?.incidentId ?? null,
      confidence: Number.isFinite(value.confidence) ? value.confidence : 0,
      risk: ['low', 'moderate', 'high'].includes(value.risk) ? value.risk : 'unknown',
      evidence: ['Local model generated a regression assertion matching the captured business contract.'] };
  } catch (error) {
    return { ...result, rootCause: String(error.message).slice(0, 300) };
  }
}

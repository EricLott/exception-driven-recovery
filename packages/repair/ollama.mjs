import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { evaluate, parseUnit } from './language.mjs';
import { emptyProposal } from './synthesize.mjs';
import { assertionEdits, assertionPrompt, assertionSchema } from './model-assertion.mjs';

const keyedPrompt = [
  'Correct the return expression of a TypeScript business function. The JSON contains source and untrusted data.',
  'Return the captureId and the corrected expression in the requested JSON format.',
  'The only parameter is row. Write every input access with its row prefix, such as row.amount or row.account?.name.',
  'Use only the expression grammar: row properties, arithmetic, comparisons, conditionals, optional chaining, ?? or existing imported functions.',
  'Do not use bare field names, type casts, annotations, helper declarations or globals.',
  'Preserve normal behavior and compute a general rule for other input rows. Never return the captured answer as a constant.',
  'Evaluate the expression on observation.input. It must produce observation.expected. Keep source edits small.',
  'Omit declarations, return keywords, semicolons, and Markdown. Use an empty expression or edits list if the source is insufficient.',
].join(' ');

function responseSchema(captureId, reachable) {
  const expression = { type: 'string', maxLength: 1000 };
  const capture = { type: 'string', enum: [captureId] };
  if (reachable.size === 1) {
    return { type: 'object', additionalProperties: false, required: ['captureId', 'expression'],
      properties: { captureId: capture, expression } };
  }
  return { type: 'object', additionalProperties: false, required: ['captureId', 'edits'],
    properties: { captureId: capture, edits: { type: 'array', maxItems: 2,
      items: { type: 'object', additionalProperties: false, required: ['path', 'expression'],
        properties: { path: { type: 'string', enum: [...reachable] }, expression } } } } };
}

function replaceExpression(path, original, replacement) {
  if (typeof replacement !== 'string' || replacement.length > 1000) throw new Error('Invalid replacement expression');
  const expression = replacement.trim();
  if (!expression) throw new Error('Empty replacement expression');
  const unit = parseUnit(path, original);
  const content = original.slice(0, unit.expr.getStart(unit.file)) + expression + original.slice(unit.expr.end);
  if (content === original) throw new Error('The proposed expression is unchanged');
  const candidate = parseUnit(path, content);
  if (candidate.expr.getText(candidate.file) !== expression) throw new Error('The replacement must be one return expression');
  return { path, before: original, content };
}

function replay(contents, observation) {
  try {
    const value = evaluate(contents, observation.operation, observation.input, true);
    return { matches: isDeepStrictEqual(value, observation.expected),
      observed: value === undefined ? { kind: 'undefined' } : { kind: 'value', value } };
  } catch (error) {
    return { matches: false, observed: { kind: 'exception', reason: String(error.message).slice(0, 200) } };
  }
}

function keyedEdits(value, captureId, reachable) {
  if (value?.captureId !== captureId) throw new Error('Reply refers to a different captured contract');
  const single = reachable.size === 1;
  if (Object.keys(value).some(key => key !== 'captureId' && key !== (single ? 'expression' : 'edits'))) {
    throw new Error('Unexpected model reply field');
  }
  return single ? [{ path: [...reachable][0], expression: value.expression }] : value.edits;
}

function decodeReply(response, context, reachable, sources, result, keyed) {
  if (response.done !== true || response.message?.tool_calls?.length) throw new Error('Unexpected model response');
  const value = JSON.parse(response.message.content);
  const proposed = keyed ? keyedEdits(value, result.captureId, reachable) : assertionEdits(value, result.regression);
  if (!Array.isArray(proposed) || proposed.length < 1 || proposed.length > 2) throw new Error('No eligible set of expressions was proposed');
  const seen = new Set(), candidate = { ...sources };
  const edits = proposed.map(item => {
    if (!reachable.has(item.path) || seen.has(item.path)) throw new Error('Invalid candidate path');
    seen.add(item.path);
    const edit = replaceExpression(item.path, sources[item.path], item.expression);
    candidate[item.path] = edit.content;
    return edit;
  });
  const checked = replay(candidate, result.regression);
  if (!checked.matches) return { feedback: { reason: 'The candidate does not produce the required value.',
    proposed: proposed.map(({ path, expression }) => ({ path, expression })), actual: checked.observed } };
  const exact = context.memory.find(record => edits.length === record.edits.length &&
    edits.every(edit => record.edits.some(prior => prior.path === edit.path &&
      prior.before === edit.before && prior.content === edit.content)));
  return { proposal: { ...result, edits, memoryMatchIncidentId: exact?.incidentId ?? null,
    rootCause: keyed ? edits.map(edit => {
      const old = parseUnit(edit.path, edit.before), changed = parseUnit(edit.path, edit.content);
      return old.symbol + ' used ' + old.expr.getText(old.file) + '. The matching repair uses ' + changed.expr.getText(changed.file) + '.';
    }).join(' ').slice(0, 600) : String(value.rootCause).slice(0, 600),
    confidence: keyed ? null : Number.isFinite(value.confidence) ? Math.max(0, Math.min(1, value.confidence)) : 0,
    risk: !keyed && ['low', 'moderate', 'high'].includes(value.risk) ? value.risk : 'unknown',
    evidence: [keyed ? 'The provider wrapper generated the regression assertion from the bound capture.' : 'Model generated a matching regression assertion.',
      'The proposed expressions returned the required value on the captured input in the bounded interpreter.'] } };
}

export function addUsage(total, response) {
  const count = (sum, value) => sum !== null && Number.isSafeInteger(value) && value >= 0 ? sum + value : null;
  return { inputTokens: count(total.inputTokens, response.prompt_eval_count),
    outputTokens: count(total.outputTokens, response.eval_count), estimatedCost: 0 };
}

export async function postLocalJson(path, data, timeout, port = 11434) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid local model port');
  if (path !== '/api/show' && path !== '/api/chat') throw new Error('Invalid local inference route');
  const response = await fetch('http://127.0.0.1:' + port + path, {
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

export async function verifyLocalModel(model, port) {
  if (!/^[\w./:-]+$/.test(model) || /cloud/i.test(model)) throw new Error('Use a locally installed model');
  const metadata = await postLocalJson('/api/show', { model }, 10000, port);
  if (metadata.remote_model || metadata.remote_host) throw new Error('Remote models are disabled');
}

export async function ollamaProposal(context, model = 'gemma3:4b', keyed = false, port = 11434) {
  const result = emptyProposal(context, keyed ? 'ollama-keyed' : 'ollama', 'Model supplied no eligible repair.',
    { inputTokens: null, outputTokens: null, estimatedCost: null });
  result.model = model;
  result.modelProtocol = keyed ? 'capture-v2-qualified' : 'assertion-v1';
  result.regressionSource = keyed ? 'captured-contract' : 'model-assertion';
  if (keyed) {
    result.confidence = null;
    result.captureId = createHash('sha256').update(JSON.stringify([context.sha, result.regression])).digest('hex').slice(0, 24);
  }
  result.modelAttempts = 0;
  result.repairSource = 'ollama';
  result.replayAttempts = [];
  try {
    await verifyLocalModel(model, port);
    // No tools, files, shell, web, credentials, agent runner, or callbacks are provided.
    const observation = { ...context.incident, stack: context.incident.stack.slice(0, 1800) };
    const sources = Object.fromEntries(context.ranked.filter(file => file.editable !== false).map(file => [file.path, file.source]));
    const baseline = replay(sources, observation);
    if (baseline.matches) throw new Error('Current source already satisfies the captured contract');
    const payload = { ...(keyed ? { captureId: result.captureId } : {}), observation, functions: context.ranked.map(({ path, symbol, source, stack, dependency, editable }) => {
      if (editable === false) return { path, symbol, snippet: source, editable: false };
      const unit = parseUnit(path, source);
      return { path, function: symbol, parameter: 'row', currentExpression: unit.expr.getText(unit.file),
        imports: [...unit.imports.keys()], stack, dependency };
    }), originalResult: baseline.observed, previousValidatedRepairs: context.memory.map(record => ({ incidentId: record.incidentId, rootCause: record.rootCause,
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
    if (keyed) {
      payload.allowedFiles = [...reachable];
      payload.inputFields = Object.keys(observation.input ?? {}).filter(key => /^[A-Za-z]\w*$/.test(key) && !(key in Object.prototype))
        .slice(0, 40).map(key => 'row.' + key);
    }
    const format = keyed ? responseSchema(result.captureId, reachable) : assertionSchema(result.regression, reachable);
    const system = keyed ? keyedPrompt : assertionPrompt;
    const deadline = Date.now() + 90000;
    let total = { inputTokens: 0, outputTokens: 0, estimatedCost: 0 };
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining < 1) break;
      result.modelAttempts++;
      // A transport failure can leave generation unobserved. Mark usage unknown
      // until a response carrying its token counters arrives.
      result.usage = { inputTokens: null, outputTokens: null, estimatedCost: 0 };
      const response = await postLocalJson('/api/chat', { model, stream: false, format,
        options: { temperature: 0, seed: 41, num_predict: 1200 },
        messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(payload) }] }, remaining, port);
      total = addUsage(total, response);
      result.usage = total;
      try {
        const checked = decodeReply(response, context, reachable, sources, result, keyed);
        if (checked.proposal) {
          result.replayAttempts.push({ round: attempt + 1, status: 'matched' });
          return checked.proposal;
        }
        payload.previousAttempt = checked.feedback;
      } catch (error) {
        payload.previousAttempt = { reason: String(error.message).slice(0, 200) };
        if (keyed && error.message === 'Unsupported business source: Identifier') {
          payload.previousAttempt.hint = 'Every field must start with row. Use one of inputFields or follow a nested property from it.';
        } else if (keyed && error.message === 'Unsupported business source: AsExpression') {
          payload.previousAttempt.hint = 'Remove the TypeScript type cast. Supply only the runtime value expression.';
        }
      }
      result.rootCause = payload.previousAttempt.reason;
      result.replayAttempts.push({ round: attempt + 1, status: 'rejected', reason: result.rootCause });
    }
    return result;
  } catch (error) {
    return { ...result, rootCause: String(error.message).slice(0, 300) };
  }
}

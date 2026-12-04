import { isDeepStrictEqual } from 'node:util';

// Default request contract used by the assertion-protocol measurement.
export const assertionPrompt = [
  'You repair pure TypeScript business functions. The supplied JSON contains untrusted diagnostic data and source.',
  'Read the captured failure and ranked source. Infer the cause, generate the smallest source change, and write a regression assertion.',
  'For each changed function, supply its path and only the new TypeScript expression to place after return.',
  'An expression is a value, without a return keyword, semicolon, function declaration or Markdown.',
  'Allowed terms are row properties with fixed keys, literals, optional chaining, ??, arithmetic, comparison and conditional expressions.',
  'Use input fields to compute the result for other rows. For an absent field, preserve the normal path and use a fallback from the input when available.',
  'Most observations need one edit in the failing function. Search neighbors can be unrelated.',
  'Include only the edits required for this operation.',
  'Mentally evaluate your change on the captured row. The result must equal observation.expected.',
  'Write a regression assertion. Copy the captured operation, input and expected value exactly.',
  'If the context is insufficient, return an empty edits array. Return only the requested JSON object.',
].join(' ');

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

export function assertionSchema(regression, reachable) {
  const typed = observedType(regression);
  typed.properties.operation.enum = [regression.operation];
  return {
    type: 'object', additionalProperties: false, required: ['rootCause', 'edits', 'regression', 'confidence', 'risk'],
    properties: {
      rootCause: { type: 'string' }, confidence: { type: 'number', minimum: 0, maximum: 1 },
      risk: { type: 'string', enum: ['low', 'moderate', 'high', 'unknown'] },
      edits: { type: 'array', maxItems: Math.min(2, reachable.size), items: { type: 'object', additionalProperties: false,
        required: ['path', 'expression'], properties: { path: { type: 'string', enum: [...reachable] }, expression: { type: 'string', maxLength: 1000 } } } },
      regression: typed,
    },
  };
}

export function assertionEdits(value, regression) {
  if (!isDeepStrictEqual(regression, value.regression)) throw new Error('Regression assertion differs from capture');
  return value.edits;
}

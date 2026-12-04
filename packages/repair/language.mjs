import ts from 'typescript';
import { readdir, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

// Only source in this small, total expression language may enter a release.
// The parser fails closed on every other TypeScript node.
const cache = new Map();
const K = ts.SyntaxKind;
const blocked = new Set(Object.getOwnPropertyNames(Object.prototype).concat(
  ['prototype', 'caller', 'callee', 'arguments', 'then', 'toJSON', 'valueOf']));
const safeName = name => /^[A-Za-z_$][\w$]*$/.test(name) && !blocked.has(name);
const ops = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b,
  '/': (a, b) => a / b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
  '<': (a, b) => a < b, '<=': (a, b) => a <= b, '===': (a, b) => a === b,
  '!==': (a, b) => a !== b,
};
const reject = detail => { throw new Error('Unsupported business source: ' + detail); };

export async function loadSources(directory) {
  const sources = Object.create(null);
  async function walk(prefix) {
    const entries = await readdir(join(directory, prefix), { withFileTypes: true });
    for (const item of entries) {
      if (item.name.startsWith('.')) continue;
      const path = posix.join(prefix, item.name);
      if (item.isSymbolicLink()) reject('symbolic link');
      if (item.isDirectory()) await walk(path);
      if (item.isFile() && path.endsWith('.ts')) {
        sources[path] = await readFile(join(directory, path), 'utf8');
      }
    }
  }
  await walk('');
  return sources;
}

function compileExpression(node, imports, file) {
  const read = n => compileExpression(n, imports, file);
  if (ts.isParenthesizedExpression(node)) return read(node.expression);
  if (ts.isIdentifier(node) && node.text === 'row') return row => row;
  if (ts.isStringLiteral(node)) return () => node.text;
  if (ts.isNumericLiteral(node) && Number.isFinite(Number(node.text))) return () => Number(node.text);
  if (node.kind === K.NullKeyword) return () => null;
  if (node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) return () => node.kind === K.TrueKeyword;
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const steps = [];
    let root = node;
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) {
      const key = ts.isPropertyAccessExpression(root) ? root.name.text :
        ts.isNumericLiteral(root.argumentExpression) || ts.isStringLiteral(root.argumentExpression) ?
          root.argumentExpression.text : reject('dynamic property lookup');
      if (!safeName(key) && !/^\d{1,4}$/.test(key)) reject('property name');
      steps.unshift({ key, optional: !!root.questionDotToken });
      root = root.expression;
    }
    const parent = read(root);
    return (row, call) => {
      let value = parent(row, call);
      for (const { key, optional } of steps) {
        if (value == null) {
          if (optional) return undefined;
          throw new TypeError('Cannot read ' + key + ' from ' + String(value));
        }
        value = Object.hasOwn(Object(value), key) ? value[key] : undefined;
      }
      return value;
    };
  }
  if (ts.isCallExpression(node)) {
    const target = imports.get(node.expression.text);
    if (!ts.isIdentifier(node.expression) || !target || node.typeArguments || node.questionDotToken ||
        node.arguments.length !== 1 || node.arguments[0].getText(file) !== 'row') reject('call');
    return (row, call) => call(target, row);
  }
  if (ts.isBinaryExpression(node)) {
    const left = read(node.left), right = read(node.right), operator = node.operatorToken.getText(file);
    if (operator === '??') return (r, c) => left(r, c) ?? right(r, c);
    if (operator === '||') return (r, c) => left(r, c) || right(r, c);
    if (operator === '&&') return (r, c) => left(r, c) && right(r, c);
    if (!Object.hasOwn(ops, operator)) reject('operator');
    return (r, c) => ops[operator](left(r, c), right(r, c));
  }
  if (ts.isConditionalExpression(node)) {
    const test = read(node.condition), yes = read(node.whenTrue), no = read(node.whenFalse);
    return (r, c) => test(r, c) ? yes(r, c) : no(r, c);
  }
  reject(K[node.kind]);
}

export function parseUnit(path, source) {
  const key = path + '\n' + source;
  if (cache.has(key)) return cache.get(key);
  if (!/^(?:[a-z][\w-]*\/)*[a-z][\w-]*\.ts$/.test(path) || typeof source !== 'string' ||
      source.length > 5000 || /\/\/\/|@ts-|sourceMappingURL|sourceURL/.test(source)) reject('file');
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  if (file.parseDiagnostics.length || file.statements.length > 8) reject('syntax');
  const imports = new Map();
  let fn;
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && !fn) {
      const match = /^import\s+\{\s*([A-Za-z]\w*)\s*\}\s+from\s+(['"])(\.\/[a-z][\w-]*\.js)\2\s*;?$/.exec(statement.getText(file));
      if (!match || !safeName(match[1]) || imports.has(match[1])) reject('import');
      imports.set(match[1], { path: posix.join(posix.dirname(path), match[3].replace(/\.js$/, '.ts')), symbol: match[1] });
    } else if (ts.isFunctionDeclaration(statement) && !fn) fn = statement;
    else reject('module declaration');
  }
  const header = fn?.body && source.slice(fn.getStart(file), fn.body.getStart(file)).trim();
  if (!header || !/^export\s+function\s+[A-Za-z]\w*\s*\(\s*row\s*:\s*any\s*\)\s*:\s*any$/.test(header) ||
      !safeName(fn.name.text) || fn.body.statements.length !== 1) reject('function signature');
  const body = fn.body.statements[0];
  if (!ts.isReturnStatement(body) || !body.expression) reject('function body');
  const expr = body.expression;
  const compiled = { path, symbol: fn.name.text, source, imports, file, expr, run: compileExpression(expr, imports, file) };
  if (cache.size >= 600) cache.delete(cache.keys().next().value);
  cache.set(key, compiled);
  return compiled;
}

function link(sources, closed) {
  const units = new Map();
  for (const [path, source] of Object.entries(sources)) {
    const unit = parseUnit(path, source);
    if (units.has(unit.symbol)) reject('duplicate export');
    units.set(unit.symbol, unit);
  }
  if (closed) {
    const done = new Set(), active = new Set();
    function visit(unit) {
      if (active.has(unit)) reject('cyclic import');
      if (done.has(unit)) return;
      active.add(unit);
      for (const target of unit.imports.values()) {
        const next = units.get(target.symbol);
        if (next?.path !== target.path) reject('missing import');
        visit(next);
      }
      active.delete(unit);
      done.add(unit);
    }
    for (const unit of units.values()) visit(unit);
  }
  return units;
}

export function validateSources(sources) { link(sources, true); return true; }

function withFrame(error, unit) {
  const e = error instanceof Error ? error : new Error('Business rule failed');
  const pos = unit.file.getLineAndCharacterOfPosition(unit.expr.getStart(unit.file));
  e.stack = (e.edrFrames ? e.stack : e.name + ': ' + e.message) + '\n    at ' + unit.symbol +
    ' (' + unit.path + ':' + (pos.line + 1) + ':' + (pos.character + 1) + ')';
  e.edrFrames = true;
  return e;
}

function evaluateFrom(units, operation, input) {
  let calls = 0;
  function invoke({ symbol, path }, row) {
    const unit = units.get(symbol);
    if (!unit || (path && path !== unit.path)) throw new Error('Source context is incomplete');
    if (++calls > 64) throw new Error('Call budget exhausted');
    try { return unit.run(row, invoke); } catch (error) { throw withFrame(error, unit); }
  }
  return invoke({ symbol: operation }, input);
}

export function evaluate(sources, operation, input, partial = false) { return evaluateFrom(link(sources, !partial), operation, input); }
export function executeCase(sources, observation, partial = false) {
  const units = link(sources, !partial);
  const result = evaluateFrom(units, observation.operation, observation.input);
  if (!isDeepStrictEqual(result, observation.expected)) {
    throw withFrame(new RangeError('Business contract failed for ' + observation.operation), units.get(observation.operation));
  }
  return result;
}

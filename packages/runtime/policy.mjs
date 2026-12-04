import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';
import { parseUnit } from '../repair/language.mjs';

export function protectedFile(name) {
  const words = name.replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2').replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
  return /(?:^|[^a-z])(?:auth[a-z]*|permission[s]?|rbac|secret[s]?|credential[s]?|token[s]?|deploy[a-z]*|polic[a-z]*|schema[s]?|migration[s]?|database|db|sql|password[s]?|session[s]?|oauth|iam|acl)(?:[^a-z]|$)/.test(words);
}

function sensitiveUnit(unit) {
  function sensitive(node) {
    if (ts.isPropertyAccessExpression(node) && protectedFile(node.name.text)) return true;
    if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) &&
        protectedFile(node.argumentExpression.text)) return true;
    return ts.forEachChild(node, sensitive);
  }
  return protectedFile(unit.path) || protectedFile(unit.symbol) || Boolean(sensitive(unit.expr));
}

function answerLiterals(unit, answer) {
  let count = 0;
  function visit(node) {
    // A fixed property key is a source address. All other string literals in
    // this expression language carry executable data, including nested arms.
    if (ts.isStringLiteral(node) && node.text === answer &&
        !(ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node)) count++;
    ts.forEachChild(node, visit);
  }
  visit(unit.expr);
  return count;
}

// A business-named helper can also determine the behavior of a protected rule.
function protectedSources(sources) {
  const units = new Map(Object.entries(sources).map(([name, source]) => [name, parseUnit(name, source)]));
  const blocked = new Set();
  function protect(unit) {
    if (!unit || blocked.has(unit.path)) return;
    blocked.add(unit.path);
    for (const item of unit.imports.values()) protect(units.get(item.path));
  }
  for (const unit of units.values()) if (sensitiveUnit(unit)) protect(unit);
  return blocked;
}

function shape(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  return file.statements.map((node) => {
    if (ts.isImportDeclaration(node)) return node.getText(file);
    if (!ts.isFunctionDeclaration(node) || !node.body) throw new Error('Only business functions can be edited.');
    return source.slice(node.getStart(file), node.body.getStart(file)).trim();
  });
}

export function screenProposal(proposal, scenario, sources, permitted) {
  if (protectedFile(scenario.path ?? '')) throw new Error('The failing operation is in a protected domain.');
  if (!Array.isArray(proposal?.edits) || proposal.edits.length < 1 || proposal.edits.length > 2)
    throw new Error('A repair must change one or two permitted source files.');
  if (!isDeepStrictEqual(proposal.regression?.input, scenario.input) ||
      !isDeepStrictEqual(proposal.regression?.expected, scenario.expected) ||
      proposal.regression?.operation !== scenario.operation)
    throw new Error('The regression must preserve the reported input and trusted business contract.');
  const seen = new Set();
  const restricted = protectedSources(sources);
  for (const { path, content } of proposal.edits) {
    if (typeof path !== 'string' || !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.ts$/.test(path) ||
        restricted.has(path) || !permitted.has(path) || !Object.hasOwn(sources, path))
      throw new Error('The proposed source is outside the permitted file list.');
    if (seen.has(path) || typeof content !== 'string' || Buffer.byteLength(content) > 8192 || content === sources[path])
      throw new Error('Invalid or empty source edit.');
    if (content.includes('///') || content.includes('@ts-') ||
        !isDeepStrictEqual(shape(path, sources[path]), shape(path, content)))
      throw new Error('Compiler directives, new imports and API changes require review.');
    const candidate = parseUnit(path, content);
    if (sensitiveUnit(candidate)) throw new Error('The edit touches protected business data.');
    if (typeof scenario.expected === 'string' &&
        answerLiterals(candidate, scenario.expected) > answerLiterals(parseUnit(path, sources[path]), scenario.expected))
      throw new Error('The repair embeds the captured string result as a new literal. Independent review is required.');
    seen.add(path);
  }
}

export function assessEvidence(checks, diagnostic, changes, patchSize) {
  const complete = (name) => checks.some((check) => check.name === name && check.passed);
  const ranked = Array.isArray(diagnostic?.ranked) ? diagnostic.ranked.slice(0, 5) : [];
  const localized = changes.every((file) => ranked.some((item) => item.path === file &&
    (item.stack === true || item.dependency === true || item.similarity >= 0.12)));
  const limited = patchSize.lines <= 12 && changes.length <= 2;
  const points = (complete('Original failure') ? 15 : 0) + (complete('Regression red') ? 15 : 0) +
    (complete('Regression green') ? 18 : 0) + (complete('Existing tests') ? 19 : 0) +
    (complete('TypeScript build') ? 12 : 0) + (localized ? 12 : 0) + (limited ? 7 : 0);
  return { confidence: points / 100, localized, limited };
}

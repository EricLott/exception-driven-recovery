import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';

export function protectedFile(name) {
  const words = name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
  return /(?:^|[^a-z])(?:auth[a-z]*|permission[s]?|rbac|secret[s]?|credential[s]?|token[s]?|deploy[a-z]*|polic[a-z]*|schema[s]?|migration[s]?|database|db|sql|password[s]?|session[s]?|oauth|iam|acl)(?:[^a-z]|$)/.test(words);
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
  for (const { path, content } of proposal.edits) {
    if (typeof path !== 'string' || !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.ts$/.test(path) ||
        protectedFile(path) || !permitted.has(path) || !Object.hasOwn(sources, path))
      throw new Error('The proposed source is outside the permitted file list.');
    if (seen.has(path) || typeof content !== 'string' || Buffer.byteLength(content) > 8192 || content === sources[path])
      throw new Error('Invalid or empty source edit.');
    if (content.includes('///') || content.includes('@ts-') ||
        !isDeepStrictEqual(shape(path, sources[path]), shape(path, content)))
      throw new Error('Compiler directives, new imports and API changes require review.');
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

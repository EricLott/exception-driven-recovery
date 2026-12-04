import ts from 'typescript';
import { posix } from 'node:path';
import { parseUnit } from './language.mjs';

// Diagnostic parsing is read-only. Executable repair uses parseUnit's narrower
// grammar even when this index can identify a method in a normal TS file.
export function indexSymbols(path, source, allPaths) {
  try {
    const unit = parseUnit(path, source);
    return [{ ...unit, kind: 'function', editable: true, startLine: 1,
      endLine: source.split('\n').length, links: [...unit.imports.values()] }];
  } catch { /* Inspect ordinary TypeScript without executing it. */ }
  if (source.length > 250_000 || !/\.[cm]?tsx?$/.test(path)) return [];
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true,
    path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const imports = new Map(), units = [];
  for (const node of file.statements.filter(ts.isImportDeclaration)) {
    const specifier = node.moduleSpecifier.text;
    if (!specifier.startsWith('.')) continue;
    const base = posix.normalize(posix.join(posix.dirname(path), specifier)).replace(/\.(?:js|ts|tsx)$/, '');
    const target = [base + '.ts', base + '.tsx', posix.join(base, 'index.ts')].find(name => allPaths.has(name));
    if (!target) continue;
    const clause = node.importClause;
    if (clause?.name) imports.set(clause.name.text, { path: target, symbol: clause.name.text });
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const item of clause.namedBindings.elements) {
        imports.set(item.name.text, { path: target, symbol: item.propertyName?.text || item.name.text });
      }
    }
  }
  function add(node, symbol, kind, className, snippet) {
    const links = new Map();
    function walk(child) {
      if (ts.isIdentifier(child) && imports.has(child.text)) links.set(child.text, imports.get(child.text));
      if (className && ts.isPropertyAccessExpression(child) && child.expression.kind === ts.SyntaxKind.ThisKeyword) {
        const member = className + '.' + child.name.text;
        if (member !== symbol) links.set(member, { path, symbol: member });
      }
      ts.forEachChild(child, walk);
    }
    walk(node);
    units.push({ path, symbol, className, kind, editable: false, links: [...links.values()],
      source: (snippet || node.getText(file)).slice(0, 2200),
      startLine: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
      endLine: file.getLineAndCharacterOfPosition(node.end).line + 1 });
  }
  for (const node of file.statements) {
    if (ts.isFunctionDeclaration(node) && node.name) add(node, node.name.text, 'function');
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (decl.initializer && ts.isIdentifier(decl.name) &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
          add(decl, decl.name.text, 'function');
        }
      }
    }
    if (ts.isClassDeclaration(node) && node.name) {
      const name = node.name.text, methods = node.members.filter(ts.isMethodDeclaration);
      add(node, name, 'class', name, 'class ' + name + ' { ' + methods.map(m => m.name.getText(file) + '(…)').join(', ') + ' }');
      for (const method of methods) add(method, name + '.' + method.name.getText(file), 'method', name);
    }
  }
  return units;
}

export const symbolKey = unit => unit.path + '#' + unit.symbol;
export function hitsFrame(unit, stack) {
  const offset = unit.path + ':';
  return stack.split('\n').some(frame => {
    const start = frame.indexOf(offset);
    if (start < 0) return false;
    const line = Number(frame.slice(start + offset.length).match(/^\d+/)?.[0]);
    return !line || (line >= unit.startLine && line <= unit.endLine);
  });
}

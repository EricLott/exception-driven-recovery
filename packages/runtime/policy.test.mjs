import { expect, test } from 'vitest';
import { screenProposal } from './policy.mjs';

test('protect indirect approval helpers and sensitive fields in a business-named file', () => {
  const source = (name, body) => 'export function ' + name + '(row: any): any { return ' + body + '; }';
  const sources = {
    'rules/discount.ts': source('discount', 'row.total + row.reserve'),
    'rules/limit.ts': 'import { discount } from "./discount.js";\n' + source('limit', 'discount(row)'),
    'rules/approval.ts': 'import { limit } from "./limit.js";\n' + source('hasPermission', 'limit(row)'),
  };
  const path = 'rules/discount.ts', scenario = { operation: 'discount', path, input: { total: 8, reserve: 2 }, expected: 6 };
  function check(files, body) {
    screenProposal({ edits: [{ path, content: source('discount', body) }], regression: scenario }, scenario, files, new Set([path]));
  }
  expect(() => check(sources, 'row.total - row.reserve')).toThrow('permitted file list');
  expect(() => check({ [path]: sources[path] }, 'row.sessionToken')).toThrow('protected business data');
  expect(() => check({ [path]: sources[path] }, 'row.total - row.reserve')).not.toThrow();
});

test('escalate new executable string answers inside nested return branches', () => {
  const path = 'business/contact.ts', prefix = 'export function contact(row: any): any { return ';
  const sources = { [path]: prefix + 'row.desk.label; }' };
  const scenario = { operation: 'contact', path, input: { desk: null, backup: 'West' }, expected: 'West' };
  function propose(expression) {
    screenProposal({ edits: [{ path, content: prefix + expression + '; }' }], regression: scenario },
      scenario, sources, new Set([path]));
  }
  for (const expression of ["row.desk ? row.desk.label : 'West'", 'row.desk?.label ?? "West"'])
    expect(() => propose(expression)).toThrow('captured string result');
  expect(() => propose('row.desk?.label ?? row.backup')).not.toThrow();
  expect(() => propose('row.desk?.label ?? row["West"]')).not.toThrow();
});

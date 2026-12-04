import { createHash } from 'node:crypto';

const errorNames = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'ContractError']);
const publicMessages = [
  [/null/i, 'Unexpected null value'],
  [/undefined/i, 'Unexpected undefined value'],
  [/contract|expected|mismatch/i, 'Business contract failed'],
  [/bound|range/i, 'Value outside supported range']
];

// Retain code locations. Discard message literals, URLs, absolute paths and application data.
export function sanitizeError(error, knownFiles = []) {
  const text = String(error?.stack ?? '').slice(0, 8192).replaceAll('\\', '/');
  const frames = [];
  for (const line of text.split('\n').slice(1, 24)) {
    const file = knownFiles.find(item => line.includes(item));
    const match = line.match(/(?:^|[/(\s])([A-Za-z0-9_.-]{1,64}\.(?:m?[jt]sx?)):(\d{1,7})(?::(\d{1,7}))?/);
    if (file) {
      const numbers = line.slice(line.indexOf(file) + file.length).match(/^:(\d{1,7})(?::(\d{1,7}))?/);
      frames.push(file + (numbers ? numbers[0] : ''));
    } else if (match) {
      frames.push(match[1] + ':' + match[2] + (match[3] ? ':' + match[3] : ''));
    }
    if (frames.length >= 6) break;
  }
  const name = errorNames.has(error?.name) ? error.name : 'Error';
  const message = publicMessages.find(([pattern]) => pattern.test(String(error?.message).slice(0, 512)))?.[1] ?? 'Application exception';
  return { name, message, stack: [name, ...frames.map(frame => '    at ' + frame)].join('\n') };
}

export function fingerprint(sha, operation, error) {
  return createHash('sha256').update(JSON.stringify([sha, operation, error.name, error.message, error.stack])).digest('hex').slice(0, 32);
}

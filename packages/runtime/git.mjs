import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Local Git only. Ignore host hooks, signing, filters and repository overrides. */
export async function git(directory, ...args) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^GIT_/i.test(name)) delete env[name];
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'EDR Local', GIT_COMMITTER_NAME: 'EDR Local',
    GIT_AUTHOR_EMAIL: 'edr@localhost', GIT_COMMITTER_EMAIL: 'edr@localhost',
    GIT_AUTHOR_DATE: '2025-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2025-01-01T00:00:00Z',
  });
  const { stdout } = await run('git', [
    '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
    '-c', 'core.longpaths=true', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'protocol.allow=never',
    '-C', directory, ...args,
  ], { env, windowsHide: true, maxBuffer: 1024 * 1024, timeout: 20000 });
  return stdout.trimEnd();
}

/** Bind the exact compiler inputs and declarative tests to the committed Git tree. */
export async function verifyTree(directory, revision, contents) {
  const listing = await git(directory, 'ls-tree', '-rz', '--full-tree', revision);
  const entries = listing.split('\0').filter(Boolean);
  if (entries.length !== Object.keys(contents).length) throw new Error('Committed release contains unexpected files.');
  for (const line of entries) {
    const match = /^100644 blob ([a-f0-9]{40})\t(.+)$/.exec(line);
    if (!match || !Object.hasOwn(contents, match[2])) throw new Error('Unexpected file type or path in committed release.');
    const bytes = Buffer.from(contents[match[2]]);
    const blob = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    if (blob !== match[1]) throw new Error('Compiled source or regression differs from the committed release.');
  }
}

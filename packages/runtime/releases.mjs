import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

/** An OS-held SQLite lock releases automatically if the worker process exits. */
export function ownDirectory(directory) {
  const db = new DatabaseSync(path.join(directory, 'release-owner.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if (error.errcode === 5 || error.errcode === 6) throw new Error('This release directory already has a live runtime owner.');
    throw error;
  }
  return () => db.close();
}

async function regularFile(file) {
  try {
    if (!(await lstat(file)).isFile()) throw new Error('Release artifact is not a regular file.');
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** The caller holds the directory lease. Never replace an installed bundle. */
export async function verifiedBundle(root, revision, build, install = false) {
  const folder = path.join(root, revision);
  for (const dir of [root, folder]) {
    if (install) await mkdir(dir, { recursive: true });
    if (!(await lstat(dir)).isDirectory()) throw new Error('Unexpected release artifact directory.');
  }
  const destination = path.join(folder, 'bundle.json');
  const expected = Buffer.from(JSON.stringify(build.modules));
  if (!(await regularFile(destination))) {
    if (!install) throw new Error('Release artifact is missing.');
    const temporary = path.join(folder, randomUUID() + '.tmp');
    const handle = await open(temporary, 'wx');
    try {
      try { await handle.writeFile(expected); await handle.sync(); } finally { await handle.close(); }
      await rename(temporary, destination);
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
  const stored = await readFile(destination);
  if (!stored.equals(expected)) throw new Error('Release artifact integrity failure.');
  return { ...build, modules: JSON.parse(stored.toString('utf8')) };
}

export function releaseArtifact(candidateSha, baseSha, sources, built) {
  const modules = Object.freeze({ ...built.modules });
  return Object.freeze({ candidateSha, baseSha, sources: Object.freeze({ ...sources }), modules,
    bundleSha256: createHash('sha256').update(JSON.stringify(modules)).digest('hex') });
}

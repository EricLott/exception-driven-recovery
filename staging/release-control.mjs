import { createHash, sign, verify } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const id = /^[a-z0-9][a-z0-9-]{0,79}$/;
const commit = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const hash = data => createHash('sha256').update(data).digest('hex');
const bytes = value => Buffer.from(JSON.stringify(value), 'utf8');
const requireValue = (valid, message) => { if (!valid) throw new Error(message); };

function approvalBody({ requestId, tenant, target, previous, candidate, artifact, operator, expiresAt }) {
  return [requestId, tenant, target, previous, candidate, artifact, operator, expiresAt];
}
export function signApproval(spec, key) {
  return { ...spec, signature: sign(null, bytes(approvalBody(spec)), key).toString('base64url') };
}

/** Match the externally retained checkpoint as well as the full hash chain. */
export function verifyAudit(events, key, checkpoint) {
  let previous = '';
  for (const [index, event] of events.entries()) {
    const body = bytes([index + 1, previous, event.action, event.details]);
    if (event.seq !== index + 1 || event.previous !== previous ||
        event.hash !== hash(body) || !verify(null, body, key, Buffer.from(event.signature, 'base64url'))) return false;
    previous = event.hash;
  }
  return checkpoint.seq === events.length && checkpoint.hash === previous;
}

/**
 * One durable, independently owned arbiter for the staging release adapter.
 * Calls originate from the authenticated gateway or trusted worker process.
 * All writes check current lease ownership inside the same database transaction.
 */
export function openReleaseControl({ database, targets, authority, auditKey, now = Date.now }) {
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS target (
      tenant TEXT, name TEXT, active TEXT NOT NULL, artifact TEXT NOT NULL,
      owner TEXT, epoch INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0,
      pending TEXT, PRIMARY KEY (tenant, name)
    );
    CREATE TABLE IF NOT EXISTS consumed (request_id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS audit (
      seq INTEGER PRIMARY KEY, previous TEXT NOT NULL, action TEXT NOT NULL, details TEXT NOT NULL,
      hash TEXT NOT NULL, signature TEXT NOT NULL
    );
  `);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function audit(action, details) {
    const entry = db.prepare('SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1').get();
    const seq = (entry?.seq ?? 0) + 1;
    const previous = entry?.hash ?? '';
    const body = bytes([seq, previous, action, details]);
    db.prepare('INSERT INTO audit VALUES (?,?,?,?,?,?)')
      .run(seq, previous, action, JSON.stringify(details), hash(body), sign(null, body, auditKey).toString('base64url'));
  }
  const configured = new Map();
  try {
    transaction(() => {
      for (const { tenant, name, revision, artifact, workers, operators } of targets) {
        requireValue(id.test(tenant) && id.test(name) && commit.test(revision) && digest.test(artifact),
          'Invalid stage target');
        requireValue(workers.length >= 1 && workers.every(worker => id.test(worker)) &&
          operators.length >= 1 && operators.every(operator => id.test(operator) && Object.hasOwn(authority, operator)),
        'Invalid stage principals');
        const key = tenant + '/' + name;
        requireValue(!configured.has(key), 'Duplicate stage target');
        configured.set(key, { workers: new Set(workers), operators: new Set(operators) });
        const inserted = db.prepare('INSERT OR IGNORE INTO target(tenant,name,active,artifact) VALUES(?,?,?,?)')
          .run(tenant, name, revision, artifact);
        if (inserted.changes) audit('target-registered', { tenant, target: name, revision, artifact });
      }
    });
  } catch (error) { db.close(); throw error; }
  function spec(tenant, target) {
    const policy = configured.get(tenant + '/' + target);
    requireValue(policy, 'Unknown stage target');
    return policy;
  }
  function row(tenant, target) {
    spec(tenant, target);
    return db.prepare('SELECT * FROM target WHERE tenant=? AND name=?').get(tenant, target);
  }
  function owned(lease) {
    const current = row(lease.tenant, lease.target);
    requireValue(now() < current.lease_until && current.owner === lease.worker &&
      current.epoch === lease.epoch && spec(lease.tenant, lease.target).workers.has(lease.worker),
    'The worker has no current release lease');
    return current;
  }
  return {
    claim({ tenant, target, worker, ttlMs }) {
      return transaction(() => {
        requireValue(spec(tenant, target).workers.has(worker) && Number.isSafeInteger(ttlMs) &&
          ttlMs >= 100 && ttlMs <= 60000, 'Invalid lease request');
        const current = row(tenant, target);
        const time = now();
        requireValue(time >= current.lease_until, 'A live release worker holds this target');
        const epoch = current.epoch + 1;
        db.prepare('UPDATE target SET owner=?,epoch=?,lease_until=? WHERE tenant=? AND name=?')
          .run(worker, epoch, time + ttlMs, tenant, target);
        audit('lease-acquired', { tenant, target, worker, epoch, at: time });
        return Object.freeze({ tenant, target, worker, epoch });
      });
    },
    prepare(lease, approval) {
      return transaction(() => {
        const current = owned(lease);
        const { requestId, tenant, target, operator, expiresAt, previous, candidate, artifact, signature } = approval;
        requireValue(lease.tenant === tenant && lease.target === target && id.test(requestId) &&
          spec(tenant, target).operators.has(operator) && Number.isSafeInteger(expiresAt) && now() < expiresAt &&
          previous === current.active && commit.test(candidate) && candidate !== previous && digest.test(artifact) &&
          typeof signature === 'string' && /^[A-Za-z0-9_-]{86}$/.test(signature) &&
          verify(null, bytes(approvalBody(approval)), authority[operator], Buffer.from(signature, 'base64url')),
        'Invalid or stale operator approval');
        requireValue(!current.pending, 'Another release is pending');
        requireValue(db.prepare('INSERT OR IGNORE INTO consumed VALUES (?)').run(requestId).changes === 1,
          'Operator approval already used');
        const pending = { requestId, tenant, target, previous, candidate, artifact, operator, expiresAt };
        db.prepare('UPDATE target SET pending=? WHERE tenant=? AND name=?').run(JSON.stringify(pending), tenant, target);
        audit('release-prepared', { ...pending, worker: lease.worker, epoch: lease.epoch, at: now() });
        return pending;
      });
    },
    complete(lease, result) {
      return transaction(() => {
        const current = owned(lease);
        requireValue(current.pending, 'No pending release');
        const pending = JSON.parse(current.pending);
        requireValue(result.requestId === pending.requestId && result.candidate === pending.candidate &&
          result.artifact === pending.artifact && typeof result.healthy === 'boolean', 'Mismatched health outcome');
        const promote = result.healthy && now() < pending.expiresAt;
        const revision = promote ? pending.candidate : current.active;
        const artifact = promote ? pending.artifact : current.artifact;
        db.prepare('UPDATE target SET active=?,artifact=?,pending=NULL WHERE tenant=? AND name=?')
          .run(revision, artifact, lease.tenant, lease.target);
        audit(promote ? 'release-promoted' : 'release-retained', {
          ...pending, revision, worker: lease.worker, epoch: lease.epoch, at: now()
        });
        return { revision, artifact, promoted: promote };
      });
    },
    current(tenant, target) {
      const current = row(tenant, target);
      return { revision: current.active, artifact: current.artifact,
        pending: current.pending && JSON.parse(current.pending), epoch: current.epoch };
    },
    events() {
      return db.prepare('SELECT * FROM audit ORDER BY seq').all()
        .map(event => ({ ...event, details: JSON.parse(event.details) }));
    },
    checkpoint() { return db.prepare('SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1').get() ?? { seq: 0, hash: '' }; },
    snapshot(filename) { db.prepare('VACUUM INTO ?').run(filename); },
    close() { db.close(); }
  };
}

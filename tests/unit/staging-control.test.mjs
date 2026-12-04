import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { openReleaseControl, signApproval, verifyAudit } from '../../staging/release-control.mjs';

it('fences the previous worker and accepts only the signed, healthy candidate', async () => {
  const operator = generateKeyPairSync('ed25519');
  const auditor = generateKeyPairSync('ed25519');
  const root = await mkdtemp(path.join(tmpdir(), 'edr-stage-control-'));
  const previous = 'a'.repeat(40), candidate = 'b'.repeat(40), artifact = 'c'.repeat(64);
  const target = { tenant: 'west', target: 'dispatch' };
  let time = 1000;
  const config = { database: path.join(root, 'control.sqlite'), authority: { 'release-owner': operator.publicKey },
    auditKey: auditor.privateKey, now: () => time, targets: [{ tenant: target.tenant, name: target.target,
      revision: previous, artifact: 'd'.repeat(64), workers: ['worker-a', 'worker-b'], operators: ['release-owner'] }] };
  let control = openReleaseControl(config);
  try {
    const a = control.claim({ ...target, worker: 'worker-a', ttlMs: 100 });
    const change = signApproval({ ...target, requestId: 'release-one', previous, candidate, artifact,
      operator: 'release-owner', expiresAt: 3000 }, operator.privateKey);
    expect(() => control.prepare(a, { ...change, candidate: 'e'.repeat(40) })).toThrow(/approval/);
    control.prepare(a, change);
    expect(control.current(target.tenant, target.target).revision).toBe(previous);
    expect(() => control.claim({ ...target, worker: 'worker-b', ttlMs: 100 })).toThrow(/live release worker/);
    control.close();
    control = openReleaseControl(config);
    time = 1101;
    const b = control.claim({ ...target, worker: 'worker-b', ttlMs: 500 });
    const result = { requestId: change.requestId, candidate, artifact, healthy: true };
    expect(() => control.complete(a, result)).toThrow(/current release lease/);
    expect(() => control.complete(b, { ...result, artifact: 'e'.repeat(64) })).toThrow(/Mismatched/);
    expect(control.complete(b, result)).toEqual({ revision: candidate, artifact, promoted: true });
    expect(() => control.prepare(b, change)).toThrow(/stale/);
    const events = control.events(), checkpoint = control.checkpoint();
    expect(verifyAudit(events, auditor.publicKey, checkpoint)).toBe(true);
    expect(verifyAudit(events.slice(0, -1), auditor.publicKey, checkpoint)).toBe(false);
    events[1].details.worker = 'worker-b';
    expect(verifyAudit(events, auditor.publicKey, checkpoint)).toBe(false);
  } finally {
    control.close();
    await rm(root, { recursive: true, force: true });
  }
});

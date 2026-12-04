import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

if (process.argv[2] === 'worker' && process.send) {
  const recover = process.argv[3] === 'recover';
  let sequence = 0;
  const responses = new Map();
  process.on('message', ({ id, value, error }) => {
    const request = responses.get(id);
    if (!request) return;
    responses.delete(id);
    if (error) request.reject(new Error(error));
    else request.resolve(value);
  });
  process.once('disconnect', () => process.exit(0));
  function call(action, data) {
    const id = ++sequence;
    const request = Promise.withResolvers();
    responses.set(id, request);
    process.send({ id, action, data });
    return request.promise;
  }
  try {
    let lease, blocked = 0;
    while (!lease) {
      try { lease = await call('claim'); }
      catch (error) {
        if (error.message !== 'A live release worker holds this target') throw error;
        blocked++;
        await delay(150);
      }
    }
    let retained;
    if (recover) {
      const { pending } = await call('current');
      if (!pending) throw new Error('The standby found no interrupted release.');
      const { requestId, candidate, artifact } = pending;
      retained = await call('retain', { requestId, candidate, artifact });
    }
    process.send({ ready: true, lease, blocked, retained });
  } catch (error) {
    process.send({ failed: error.message });
    process.disconnect();
  }
}

export function startLeaseWorker({ control, target, worker, ttlMs, recover = false }) {
  const child = fork(fileURLToPath(import.meta.url), ['worker', recover ? 'recover' : 'hold'], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true, execArgv: [],
    env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}
  });
  const ready = Promise.withResolvers();
  const timer = setTimeout(() => { ready.reject(new Error('The staging worker did not take ownership.')); child.kill(); }, 35000);
  const exited = new Promise(resolve => child.once('exit', resolve));
  let lease;
  child.on('message', packet => {
    if (packet.ready) { clearTimeout(timer); ready.resolve(packet); return; }
    if (packet.failed) { clearTimeout(timer); ready.reject(new Error(packet.failed)); return; }
    try {
      let value;
      const broker = control();
      if (packet.action === 'claim') {
        if (lease) throw new Error('Worker already holds a lease.');
        value = lease = broker.claim({ ...target, worker, ttlMs });
      } else if (packet.action === 'current' && recover && lease) {
        value = broker.current(target.tenant, target.target);
      } else if (packet.action === 'retain' && recover && lease) {
        value = broker.complete(lease, { ...packet.data, healthy: false });
      } else throw new Error('Stage worker action is outside its authority.');
      child.send({ id: packet.id, value });
    } catch (error) { if (child.connected) child.send({ id: packet.id, error: error.message }); }
  });
  child.on('error', error => { clearTimeout(timer); ready.reject(error); });
  child.once('exit', () => {
    clearTimeout(timer);
    ready.reject(new Error('The staging worker exited before taking ownership.'));
  });
  // A caller may perform health checks before waiting on a standby.
  void ready.promise.catch(() => {});
  return { pid: child.pid, ready: ready.promise, async stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  } };
}

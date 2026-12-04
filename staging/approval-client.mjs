import { fork } from 'node:child_process';
import { createPublicKey, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export async function openStageApprover({ tenant, target, operator }) {
  const child = fork(fileURLToPath(new URL('./approval-worker.mjs', import.meta.url)), [tenant, target, operator], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true, execArgv: [],
  });
  const waiting = new Map();
  const ready = Promise.withResolvers();
  child.on('message', packet => {
    if (packet.publicKey) ready.resolve(packet);
    else waiting.get(packet.id)?.(packet);
  });
  child.on('error', error => ready.reject(error));
  child.once('exit', () => {
    ready.reject(new Error('The stage approval process exited.'));
    for (const done of waiting.values()) done({ error: 'The stage approval process exited.' });
  });
  function within(promise, message) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), 10000);
    })]).finally(() => clearTimeout(timer));
  }
  try {
    const { publicKey, pid } = await within(ready.promise, 'The stage approval process did not start.');
    return {
      publicKey: createPublicKey(publicKey), pid,
      async approve(approval) {
        const id = randomUUID();
        const response = Promise.withResolvers();
        waiting.set(id, response.resolve);
        try {
          child.send({ id, approval }, error => { if (error) response.reject(error); });
          const packet = await within(response.promise, 'The stage approval timed out.');
          if (packet.error) throw new Error(packet.error);
          return packet.signed;
        } finally { waiting.delete(id); }
      },
      async close() {
        if (!child.connected) return;
        const finished = new Promise(resolve => child.once('exit', resolve));
        child.disconnect();
        await within(finished, 'The stage approval process did not exit.');
      }
    };
  } catch (error) {
    child.kill();
    throw error;
  }
}

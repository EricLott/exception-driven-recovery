import vm from 'node:vm';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { open, readFile, unlink } from 'node:fs/promises';
import { createInterface } from 'node:readline';

// Shared by the local runtime and the isolated worker. The host accepts only
// independently compiled modules from the restricted business expression grammar.
export function openCompiled(modules) {
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  const cache = new Map(), operations = new Map();
  function load(name) {
    if (cache.has(name)) return cache.get(name);
    if (!Object.hasOwn(modules, name)) throw new Error('Module outside the deployment.');
    const exports = Object.create(null);
    cache.set(name, exports);
    const requireLocal = specifier => {
      if (!specifier.startsWith('.')) throw new Error('Only relative business modules are permitted.');
      return load(path.posix.normalize(path.posix.join(path.posix.dirname(name), specifier)).replace(/\.(?:js|ts)$/, '') + '.js');
    };
    new vm.Script('(function(exports,require){' + modules[name] + '\n})', { filename: name })
      .runInContext(context, { timeout: 200 })(exports, requireLocal);
    return exports;
  }
  for (const name of Object.keys(modules)) for (const [key, fn] of Object.entries(load(name))) {
    if (operations.has(key)) throw new Error('Duplicate business operation: ' + key);
    operations.set(key, fn);
  }
  const invoke = new vm.Script('__invoke(__input)', { filename: 'business-contract' });
  return test => {
    if (!operations.has(test.operation)) throw new Error('Unknown business operation.');
    context.__invoke = operations.get(test.operation);
    context.__input = structuredClone(test.input);
    try {
      const value = structuredClone(invoke.runInContext(context, { timeout: 250 }));
      if (!isDeepStrictEqual(value, test.expected)) throw new Error('The operation violated its business contract.');
      return value;
    } finally {
      delete context.__invoke;
      delete context.__input;
    }
  };
}

async function isolationFacts() {
  const status = await readFile('/proc/self/status', 'utf8');
  const root = (await readFile('/proc/self/mountinfo', 'utf8')).split('\n').map(s => s.split(' ')).find(r => r[4] === '/');
  // /tmp is normally writable by any uid in this image. Verify the actual
  // worker sees the read-only mount while it can still read the base OS file.
  const osReadable = (await readFile('/etc/os-release', 'utf8')).includes('ID=');
  const sentinel = '/tmp/edr-readonly-check-' + process.pid;
  let scratchWriteErrno;
  try {
    const file = await open(sentinel, 'wx');
    await file.close();
    await unlink(sentinel);
    scratchWriteErrno = 'writable';
  } catch (error) { scratchWriteErrno = error.code; }
  return { uid: process.getuid(), gid: process.getgid(), rootReadOnly: root?.[5].split(',').includes('ro') === true,
    osReadable, scratchWriteErrno,
    effectiveCaps: status.match(/^CapEff:\s*(\w+)$/m)?.[1],
    noNewPrivileges: /^NoNewPrivs:\s*1$/m.test(status),
    networkDevices: Object.keys(networkInterfaces()).sort(), node: process.version };
}

export async function runContainerWorker() {
  let invoke, cases, failed = false;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let id;
    try {
      const request = JSON.parse(line);
      id = request.id;
      let value;
      if (request.kind === 'load' && !invoke) {
        const { candidateSha, bundleSha256, modules, smoke } = request;
        const digest = createHash('sha256').update(JSON.stringify(modules)).digest('hex');
        if (digest !== bundleSha256) throw new Error('Artifact digest mismatch.');
        const facts = await isolationFacts();
        if (facts.uid !== 65532 || facts.gid !== 65532 || !facts.rootReadOnly || !facts.noNewPrivileges ||
            !facts.osReadable || facts.scratchWriteErrno !== 'EROFS' ||
            !/^0+$/.test(facts.effectiveCaps) || facts.networkDevices.some(name => name !== 'lo'))
          throw new Error('The worker did not meet the isolation policy.');
        invoke = openCompiled(modules);
        cases = smoke;
        value = { ...facts, hostname: (await readFile('/etc/hostname','utf8')).trim(), candidateSha, bundleSha256: digest };
      } else if (request.kind === 'health' && invoke) {
        value = !failed;
        if (value) for (const test of cases) invoke(test);
      } else if (request.kind === 'fail' && invoke) {
        failed = true;
        value = true;
      } else if (request.kind === 'invoke' && invoke && !failed) {
        value = invoke(request.test);
      } else throw new Error('Invalid worker request.');
      process.stdout.write(JSON.stringify({ id, ok: true, value }) + '\n');
    } catch (error) {
      process.stdout.write(JSON.stringify({ id, ok: false, error: String(error.message).slice(0, 200) }) + '\n');
    }
  }
}

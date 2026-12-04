import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const entry = `
import { existsSync, lstatSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { offlineProposal } from './synthesize.mjs';
const raw = [];
let length = 0;
for await (const chunk of process.stdin) {
  length += chunk.length;
  if (length > 524288) throw Error('Staging context is too large.');
  raw.push(chunk);
}
const context = JSON.parse(Buffer.concat(raw).toString('utf8'));
const proposal = offlineProposal(context);
const status = Number(process.getuid());
let writeBlocked = false;
try { writeFileSync('/agent/probe-must-not-exist', 'synthetic'); }
catch (error) { writeBlocked = ['EACCES', 'EROFS', 'EPERM'].includes(error.code); }
const externalInterfaces = Object.values(networkInterfaces()).flat().filter(item => !item.internal).length;
if (status === 0 || existsSync('/host-only-stage-marker') || process.env.GITHUB_TOKEN ||
    process.env.EDR_STAGE_HOST_MARKER || !writeBlocked || externalInterfaces ||
    !lstatSync('/agent/synthesize.mjs').isFile()) throw Error('Unexpected agent isolation.');
console.log(JSON.stringify({ proposal, evidence: { uid: status, hostMarkerVisible: false,
  tokenPresent: false, writeBlocked, externalInterfaces } }));
`;

export async function openIsolatedAgent({ directory, imageId, context = 'desktop-linux' }) {
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error('Use a verified local image digest.');
  const capsule = path.resolve(directory, 'agent');
  if (/[\r\n,]/.test(capsule)) throw new Error('Invalid capsule mount path.');
  await mkdir(path.join(capsule, 'node_modules'), { recursive: true });
  for (const name of ['language.mjs', 'synthesize.mjs']) await cp(path.resolve('packages/repair', name), path.join(capsule, name));
  await cp(path.resolve('node_modules/typescript'), path.join(capsule, 'node_modules/typescript'), { recursive: true });
  await writeFile(path.join(capsule, 'worker.mjs'), entry, { flag: 'wx' });
  await writeFile(path.join(directory, 'host-only-stage-marker'), 'synthetic', { flag: 'wx' });
  const evidence = [];
  return {
    evidence,
    async propose(packet) {
      const input = JSON.stringify(packet);
      if (Buffer.byteLength(input) > 524288) throw new Error('Staging context is too large.');
      const name = 'edr-stage-agent-' + randomUUID().replaceAll('-', '');
      const args = ['--context', context, 'run', '--pull', 'never', '--rm', '-i', '--name', name,
        '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--user', '1000:1000', '--memory', '256m', '--pids-limit', '64',
        '--mount', 'type=bind,src=' + capsule + ',dst=/agent,readonly',
        imageId, 'node', '/agent/worker.mjs'];
      try {
        const { stdout } = await new Promise((resolve, reject) => {
          const child = execFile('docker', args, { timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true,
            env: { ...process.env, EDR_STAGE_HOST_MARKER: 'synthetic' } },
            (error, stdout) => error ? reject(error) : resolve({ stdout }));
          child.stdin.on('error', () => {});
          child.stdin.end(input);
        });
        const result = JSON.parse(stdout);
        evidence.push({ containerName: name, imageId, network: 'none', readOnly: true, ...result.evidence });
        return result.proposal;
      } catch (error) {
        await run('docker', ['--context', context, 'rm', '-f', name],
          { timeout: 8000, windowsHide: true }).catch(() => {});
        throw error;
      }
    }
  };
}

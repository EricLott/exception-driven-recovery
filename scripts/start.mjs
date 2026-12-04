import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// npm supplies the path to its own JS entry point. Avoids platform-specific shells.
const root = fileURLToPath(new URL('../', import.meta.url));
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Start the lab with npm start');
function run(args) {
  const p = spawnSync(process.execPath, [npm, ...args], { cwd: root, stdio: 'inherit' });
  if (p.status !== 0) process.exit(p.status ?? 1);
}
if (!existsSync(path.join(root, 'node_modules/.package-lock.json'))) run(['ci', '--no-audit', '--no-fund']);
run(['run', 'build']);
await import('../apps/server/main.mjs');

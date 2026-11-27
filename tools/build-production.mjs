import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const vite = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));
const result = spawnSync(process.execPath, [vite, 'build', '--mode', 'production'], {
  cwd: root, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' }
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

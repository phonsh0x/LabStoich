import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'tools', 'windows-launcher');
const goVersion = 'go1.27.4';
const args = process.argv.slice(2);
const runTests = args.at(-1) === '--test';
if (runTests) args.pop();
if (args.length < 1 || args.length > 2) {
  console.error('用法：node tools/build-windows.mjs <输出 EXE> [Go 可执行文件] [--test]');
  process.exit(2);
}
const output = resolve(args[0]);
const go = args[1] ? resolve(args[1]) : 'go';
const env = { ...process.env, CGO_ENABLED: '0', GOOS: 'windows', GOARCH: 'amd64', GOAMD64: 'v1',
  GOTOOLCHAIN: 'local', GOWORK: 'off', GOENV: 'off', GOFLAGS: '', GOEXPERIMENT: '',
  GOPROXY: 'off', GOSUMDB: 'off' };

function run(command, cwd, capture = false) {
  const result = spawnSync(go, command, { cwd, env, windowsHide: true,
    encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Go 命令失败：' + command[0]);
  return result.stdout?.trim();
}

const version = run(['env', 'GOVERSION'], root, true);
if (version !== goVersion) throw new Error('构建要求 ' + goVersion + '，实际为 ' + version);
const goRoot = run(['env', 'GOROOT'], root, true);
const manifest = JSON.parse(readFileSync(join(source, 'approved-dist.json'), 'utf8'));
const tmp = realpathSync(tmpdir());
const stage = mkdtempSync(join(tmp, 'labstoich-launcher-'));

try {
  for (const name of ['go.mod', 'http.go', 'main_windows.go', 'main_windows_test.go']) {
    copyFileSync(join(source, name), join(stage, name));
  }
  for (const [name, hash] of Object.entries(manifest)) {
    if (!/^dist\/(?:index\.html|assets\/[A-Za-z0-9_-]+\.(?:js|css)|assets\/resources-[A-Za-z0-9_-]+\.json|fonts\/[A-Za-z0-9_.-]+\.(?:txt|woff2))$/.test(name)) {
      throw new Error('无效的生产资源路径：' + name);
    }
    const bytes = readFileSync(join(root, name));
    if (createHash('sha256').update(bytes).digest('hex') !== hash) {
      throw new Error('生产资源与已验收构建不符：' + name);
    }
    const target = join(stage, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  const notices = [
    ['LabStoich-LICENSE.txt', join(root, 'LICENSE')],
    ['THIRD-PARTY-NOTICES.txt', join(root, 'THIRD-PARTY-NOTICES.md')],
    ['Atomic-Mass-Data-NOTICES.txt', join(root, 'docs/ATOMIC_MASS_DATA.md')],
    ['Compound-Data-NOTICES.txt', join(root, 'data/NOTICES.md')],
    ['OpenFF-LICENSE.txt', join(root, 'data/OpenFF-LICENSE.txt')],
    ['Inter-LICENSE.txt', join(root, 'public/fonts/LICENSE-Inter.txt')],
    ...['papaparse', 'xlsx', 'saxes', 'xmlchars', 'openchemlib-js', 'openchemlib-core'].map(name => [name + '.txt', join(root, 'third-party-licenses', name + '.txt')]),
    ...['LICENSE', 'PATENTS'].map(name => ['Go-' + name + '.txt', join(goRoot, name)]),
    ...['crypto', 'net', 'sys', 'text'].flatMap(module => ['LICENSE', 'PATENTS'].map(name =>
      ['Go-x-' + module + '-' + name + '.txt', join(goRoot, 'src/vendor/golang.org/x', module, name)]))
  ];
  mkdirSync(join(stage, 'notices'));
  for (const [name, file] of notices) copyFileSync(file, join(stage, 'notices', name));
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  writeFileSync(join(stage, 'notices/index.txt'), 'LabStoich ' + version + '\n许可证与版权声明\n\n' +
    notices.map(([name]) => 'http://127.0.0.1:4173/licenses/' + name).join('\n') + '\n');
  if (runTests) run(['test', '-trimpath', '-buildvcs=false', './...'], stage);
  run(['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w -buildid=', '-o', output, '.'], stage);
} finally {
  const actual = realpathSync(stage);
  if (actual.startsWith(tmp + sep) && dirname(actual) === tmp && basename(actual).startsWith('labstoich-launcher-')) {
    rmSync(actual, { recursive: true });
  }
}

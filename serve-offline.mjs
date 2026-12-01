import { createServer } from 'node:http';
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const host = '127.0.0.1';
const port = 4173;
const authority = host + ':' + port;
const origin = 'http://' + authority;
const dist = fileURLToPath(new URL('./dist/', import.meta.url));
const formats = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  woff2: 'font/woff2',
  txt: 'text/plain; charset=utf-8'
};
const assets = new Map();

function index(directory, prefix = '') {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!/^[A-Za-z0-9_.-]+$/.test(entry.name) || entry.name.startsWith('.')) continue;
    const disk = join(directory, entry.name);
    const key = prefix + '/' + entry.name;
    if (entry.isDirectory()) index(disk, key);
    else if (entry.isFile()) {
      const type = formats[entry.name.split('.').at(-1)];
      if (type) assets.set(key, { disk, type, size: statSync(disk).size });
    }
  }
}

try {
  index(dist);
  if (!assets.has('/index.html')) throw new Error('缺少 dist/index.html');
} catch (error) {
  console.error('离线资源不可用。请使用完整解压的离线包，或先执行 npm run build。');
  process.exit(1);
}

const headers = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-cache'
};
const server = createServer((request, response) => {
  const answer = (status, text, extra = {}) => {
    response.writeHead(status, { ...headers, ...extra, 'Content-Type': 'text/plain; charset=utf-8' });
    response.end(request.method === 'HEAD' ? undefined : text);
  };
  if (request.headers.host !== authority) return answer(400, '使用本机地址 ' + origin);
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return answer(405, '仅支持读取。', { Allow: 'GET, HEAD' });
  }
  const target = request.url?.split('?', 1)[0];
  const file = assets.get(target === '/' ? '/index.html' : target);
  if (!file) return answer(404, '资源不存在。');
  response.writeHead(200, { ...headers, 'Content-Type': file.type, 'Content-Length': file.size });
  if (request.method === 'HEAD') return response.end();
  const stream = createReadStream(file.disk);
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  stream.pipe(response);
});
server.on('error', error => {
  if (error.code === 'EADDRINUSE') console.error(origin + ' 已占用。请关闭旧的 LabStoich 离线服务后再重试。');
  else console.error('启动失败。', error.message);
  process.exitCode = 1;
});
server.listen(port, host, () => console.log('LabStoich 已就绪。请打开 ' + origin + '/，按 Ctrl+C 停止。'));

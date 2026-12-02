'use strict';
// 로컬 테스트용 정적 파일 서버 (실제 사용은 HTTPS 호스팅 - README 참고)
// 실행: node server.js [--open]
const http = require('http');
const fsp = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT) || 5317;
const URL_BASE = `http://localhost:${PORT}/`;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, URL_BASE);
  const rel = pathname.endsWith('/') ? pathname + 'index.html' : pathname;
  const file = path.resolve(PUBLIC_DIR, '.' + decodeURIComponent(rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  try {
    const data = await fsp.readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
});

function openApp() {
  const [cmd, args] = process.platform === 'win32'
    ? ['cmd', ['/c', 'start', '', 'msedge', `--app=${URL_BASE}`]]
    : process.platform === 'darwin' ? ['open', [URL_BASE]] : ['xdg-open', [URL_BASE]];
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
}

server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.log(`이미 실행 중입니다: ${URL_BASE}`);
  if (process.argv.includes('--open')) openApp();
  setTimeout(() => process.exit(0), 500);
});

server.listen(PORT, () => {
  console.log(`유튜브 보관함 (테스트 서버): ${URL_BASE}`);
  console.log('종료하려면 Ctrl+C');
  if (process.argv.includes('--open')) openApp();
});

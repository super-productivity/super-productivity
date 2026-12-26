// Serves built web apps: <port 4250> the development build, 4251.. the folders in OLD_DIRS.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
const types = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
  svg: 'image/svg+xml',
  wasm: 'application/wasm',
  woff2: 'font/woff2',
  png: 'image/png',
};
const roots = [
  process.env.WEB_DIR ?? '.tmp/web/browser',
  ...(process.env.OLD_DIRS ?? '.tmp/released/v20.4.0,.tmp/released/v19.1.0').split(','),
];
roots.forEach((dir, i) => {
  const root = resolve(dir);
  createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const file = resolve(root, `.${path === '/' ? '/index.html' : path}`);
    const data =
      file.startsWith(root + sep) && (await readFile(file).catch(() => undefined));
    if (!data) return res.writeHead(404).end();
    res.writeHead(200, {
      'content-type': types[extname(file).slice(1)] ?? 'application/octet-stream',
    });
    res.end(data);
  }).listen((+process.env.STATIC_PORT || 4250) + i, '127.0.0.1');
});

// Serves the built web app.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
process.chdir(new URL('../../..', import.meta.url).pathname);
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
  '.tmp/web-v20.4.0/browser',
  '.tmp/web-copy/browser',
  '.tmp/web-master/browser',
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
  }).listen((+process.env.STATIC_PORT || 4260) + i, '127.0.0.1');
});

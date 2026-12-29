// Serves the build with the planted faults: port 4400 without any, 4401 with the first, …
//   node tools/field-sync/faults/serve.mjs <folder with index.html> 4400=none 4401=r01 4402=r01,r07
// Everything that is opened at an address has its faults on, also in tests that know nothing of it.
import http from 'node:http';
import {
  createReadStream,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { extname, join, resolve } from 'node:path';

const [folder, ...ports] = process.argv.slice(2);
const dir = resolve(folder);
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};
// Parts of the page that load later: a test that goes offline before that would fail for it.
// The real app has a service worker, which most tests switch off.
const chunks = readdirSync(dir).filter(
  (f) => f.endsWith('.js') && f !== 'ngsw-worker.js',
);
const FETCH_ALL = `addEventListener('load', async () => { for (const c of ${JSON.stringify(chunks)}) await fetch(c).then((r) => r.arrayBuffer()).catch(() => 0); });`;
for (const entry of ports) {
  const [port, faults] = entry.split('=');
  http
    .createServer((req, res) => {
      const path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
      const isFile = path.startsWith(dir) && existsSync(path) && statSync(path).isFile();
      if (!isFile && extname(path)) return void res.writeHead(404).end();
      const file = isFile ? path : join(dir, 'index.html');
      res.writeHead(200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': file.endsWith('.html') ? 'no-store' : 'max-age=3600',
      });
      if (!file.endsWith('index.html')) return void createReadStream(file).pipe(res);
      const on = faults === 'none' ? '' : faults;
      res.end(
        readFileSync(file, 'utf8').replace(
          /<head[^>]*>/,
          (head) =>
            `${head}<script>globalThis.__faults = ${JSON.stringify(on)};${FETCH_ALL}</script>`,
        ),
      );
    })
    .listen(Number(port), '127.0.0.1');
}
console.log(`${ports.length} addresses`);

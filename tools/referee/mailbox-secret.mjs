// Can the box server read a task? Looks from the outside: everything that goes to and from it,
// its files, and its whole memory. Linux only.
//   MAILBOX_ROOT=<checkout> node tools/referee/mailbox-secret.mjs <app>
import { spawn } from 'node:child_process';
import http from 'node:http';
import {
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  closeSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';

process.env.TZ ??= 'Europe/Berlin';
const PORT = 1913;
const TAP = 1914;
process.env.BOX_URL = `http://127.0.0.1:${TAP}`;
const { createAccount, Device, launch, serveApp, SERVER } =
  await import('./lib/device.mjs');
const { MailboxDevice, reachBox } = await import('./lib/mailbox-device.mjs');
const dir = mkdtempSync(join(tmpdir(), 'referee-secret-'));
const server = spawn(
  'node',
  [join(process.env.MAILBOX_ROOT, '.tmp/mcp-mailbox/box.cjs')],
  {
    env: { ...process.env, MCP_DIR: dir, MCP_PORT: String(PORT), SYNC_URL: SERVER },
    stdio: ['ignore', 'pipe', 'inherit'],
  },
);
await new Promise((r) => server.stdout.once('data', r));
const traffic = [];
const tap = http
  .createServer((req, res) => {
    const parts = [
      Buffer.from(`${req.method} ${req.url} ${JSON.stringify(req.headers)}\n`),
    ];
    const out = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (a) => {
        const back = [];
        res.writeHead(a.statusCode, a.headers);
        a.on('data', (c) => (back.push(c), res.write(c)));
        a.on('end', () => (traffic.push(Buffer.concat([...parts, ...back])), res.end()));
      },
    );
    out.on('error', () => res.destroy());
    res.on('close', () => out.destroy());
    req.on('data', (c) => (parts.push(c), out.write(c)));
    req.on('end', () => out.end());
  })
  .listen(TAP, '127.0.0.1');

/** The ways a text can lie there. In base64 it has three, by where it begins. */
const formsOf = (text) => {
  const b = Buffer.from(text);
  const forms = {
    plain: b,
    utf16: Buffer.from(text, 'utf16le'),
    hex: Buffer.from(b.toString('hex')),
  };
  for (const n of [0, 1, 2]) {
    const s = Buffer.concat([Buffer.alloc(n), b]).toString('base64');
    forms[`base64 ${n}`] = Buffer.from(s.slice(n ? 4 : 0, -4));
  }
  return forms;
};
const memoryOf = (pid) => {
  const fd = openSync(`/proc/${pid}/mem`, 'r');
  const parts = [];
  for (const line of readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n')) {
    const m = /^([0-9a-f]+)-([0-9a-f]+) r/.exec(line);
    if (!m || /\[v(var|syscall|dso)/.test(line)) continue;
    const [from, to] = [parseInt(m[1], 16), parseInt(m[2], 16)];
    for (let at = from; at < to; at += 1 << 24) {
      const buffer = Buffer.alloc(Math.min(1 << 24, to - at));
      try {
        parts.push(buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, at)));
      } catch {
        // Not everything that is mapped can be read.
      }
    }
  }
  closeSync(fd);
  return parts;
};
const files = (d) =>
  readdirSync(d).flatMap((n) =>
    statSync(join(d, n)).isDirectory() ? files(join(d, n)) : [join(d, n)],
  );
const unpacked = (b) =>
  [gunzipSync, inflateSync, brotliDecompressSync].flatMap((f) => {
    try {
      return [f(b)];
    } catch {
      return [];
    }
  });

const browser = await launch();
const app = await serveApp(process.argv[2]);
const account = await createAccount(`secret-${Date.now()}`);
const tag = randomBytes(4).toString('hex');
const secret = {
  title: `Zebrafinch quokka ${tag}`,
  'note on the task': `Marzipan submarine ${tag}`,
  "the assistant's new title": `Ocelot harmonica ${tag}`,
  "the assistant's new task": `Pangolin trombone ${tag}`,
  'archived task': `Axolotl bassoon ${tag}`,
  project: `Wombat orchestra ${tag}`,
};
const time = Date.now();
const phone = await Device.make(browser, 'A', { app: app.url });
await reachBox(phone);
await phone.open(time);
const ids = {};
const run = async (verb, ...args) => {
  const r = await phone.page.evaluate(
    ([i, v, a]) => verbs.run(i, v, a),
    [ids, verb, args],
  );
  if (r.gone) throw new Error(r.gone);
  if (r.made) ids[args[0]] ??= r.made;
};
await run('project', secret.project);
await run('add', secret.title, secret.project);
await run('notes', secret.title, secret['note on the task']);
await run('add', secret['archived task'], secret.project);
await run('done', secret['archived task']);
await run('archive', secret['archived task']);
await phone.connect(account, true);
await phone.sync();
const assistant = await MailboxDevice.add('M', phone, time);
const box = JSON.parse(
  /const BOX\s*=\s*(\{.*?\});/.exec(readFileSync(assistant.file, 'utf8'))[1],
);
const copyKey = await phone.page.evaluate(() => referee.get('mailbox')._key().key);
const read = await assistant.call('find_tasks', { source: 'all', includeDone: true });
await assistant.call('get_tasks', {
  ids: [ids[secret.title], ids[secret['archived task']]],
});
const changed = await assistant.call('edit_tasks', {
  tasks: [{ id: ids[secret.title], title: secret["the assistant's new title"] }],
});
// One request also has to wait, so that it lies on the server.
await phone.shut();
await new Promise((r) => setTimeout(r, 5000));
const waits = await assistant.call('create_tasks', {
  tasks: [{ title: secret["the assistant's new task"] }],
});
console.log(
  `The assistant read ${read.total} tasks, a change was "${changed.status}", another is "${waits.status}".`,
);

const look = (what) => {
  const places = {
    traffic: [...traffic, ...traffic.flatMap(unpacked)],
    files: files(dir)
      .map((f) => readFileSync(f))
      .flatMap((b) => [b, ...unpacked(b)]),
    memory: memoryOf(server.pid),
  };
  for (const [name, text] of Object.entries(what)) {
    const found = Object.entries(places).flatMap(([place, list]) =>
      Object.entries(formsOf(text))
        .filter(([, f]) => list.some((b) => b.includes(f)))
        .map(([form]) => `${place} (${form})`),
    );
    console.log(
      `${found.length ? 'FOUND    ' : 'not there'} ${name}${found.length ? `: ${found.join(', ')}` : ''}`,
    );
  }
  return places;
};
const places = look({
  ...secret,
  'the password': 'referee-password',
  "the copy's key": copyKey,
  "the assistant's key": box.key,
});
const size = (l) => Math.round(l.reduce((n, b) => n + b.length, 0) / 1024);
console.log(
  `Searched: ${traffic.length} calls with ${size(traffic)} KB, ${files(dir).length} files with ${size(places.files)} KB, ${Math.round(size(places.memory) / 1024)} MB of memory.`,
);
console.log('\nWhat it does have:');
look({
  "the assistant's token": box.token,
  'the sign-in of the account for sync': account.token,
  'the id of a task': ids[secret.title],
});
console.log(
  '\nDoes the search work? The same title sent in the open, and one in base64:',
);
const open = `Plain giraffe ${tag}`;
const open64 = `Hidden giraffe ${tag}`;
for (const locked of [open, Buffer.from(`xy${open64} and more`).toString('base64')])
  await fetch(`${process.env.BOX_URL}/box/ask`, {
    method: 'POST',
    headers: { authorization: `Bearer ${box.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      id: `plain-${Math.random()}`,
      locked,
      rev: (
        await (
          await fetch(`${process.env.BOX_URL}/box/look`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${box.token}`,
              'content-type': 'application/json',
            },
            body: '{"parts":[]}',
          })
        ).json()
      ).rev,
    }),
  });
look({ 'planted in the open': open, 'planted in base64': open64 });
await browser.close();
tap.close();
server.kill();
process.exit(0);

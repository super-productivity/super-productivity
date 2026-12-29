// What WebDAV servers really do with the things that a shared file depends on.
//   node tools/field-sync/files/probe-storage.mjs <name>=<user>:<password>@<url> ...   prints CSV
import http from 'node:http';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const servers = process.argv.slice(2).map((arg) => {
  const [, name, user, password, url] = arg.match(/^(\w+)=([^:]+):([^@]+)@(.+)$/);
  return {
    name,
    url,
    auth: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
  };
});
const probe = async ({ name, url, auth }) => {
  const dir = `${url}probe-${Date.now()}/`;
  const ask = async (method, path, { body, headers = {} } = {}) => {
    const signal = AbortSignal.timeout(15_000);
    let r;
    try {
      r = await fetch(dir + path, {
        method,
        body,
        signal,
        headers: { Authorization: auth, ...headers },
      });
    } catch (e) {
      return { status: 999, etag: null, oc: null, text: `no answer: ${e.name}` };
    }
    return {
      status: r.status,
      etag: r.headers.get('etag'),
      oc: r.headers.get('oc-etag'),
      text: await r.text(),
    };
  };
  const put = (path, body, headers) => ask('PUT', path, { body, headers });
  const tagOf = async (path) => {
    const r = await ask('GET', path);
    return r.oc ?? r.etag;
  };
  const found = new Proxy(
    {},
    {
      set: (_, question, answer) => {
        console.log(
          [name, question, String(answer)]
            .map((c) => `"${c.replaceAll('"', "'")}"`)
            .join(','),
        );
        return true;
      },
    },
  );
  await ask('MKCOL', '');
  // --- conditional writes
  await put('a', 'one');
  found.etag = await tagOf('a');
  found['create over an existing file'] = (
    await put('a', 'two', { 'If-None-Match': '*' })
  ).status;
  await put('a', 'three');
  await sleep(1100);
  const old = await tagOf('a');
  await put('a', 'a newer text');
  found['write with an outdated tag'] = (
    await put('a', 'stale', { 'If-Match': old })
  ).status;
  found['outdated write replaced the file'] = (await ask('GET', 'a')).text === 'stale';
  // --- two at the same moment
  const race = async (n, headersOf, body) => {
    let both = 0;
    let none = 0;
    let lost = 0;
    for (let i = 0; i < n; i++) {
      const path = headersOf === 'create' ? `new-${i}` : 'race';
      if (headersOf !== 'create') {
        await put(path, `base ${i}`);
        await sleep(15);
      }
      const headers =
        headersOf === 'create'
          ? { 'If-None-Match': '*' }
          : { 'If-Match': await tagOf(path) };
      const all = await Promise.all(
        [0, 1].map((k) => put(path, `${k} ${i} ${body}`, headers)),
      );
      const ok = all.filter((r) => r.status < 300).length;
      if (ok === 2) both++;
      if (ok === 0) none++;
      const winner = all.findIndex((r) => r.status < 300);
      if (ok === 1 && !(await ask('GET', path)).text.startsWith(`${winner} ${i} `))
        lost++;
    }
    return `both accepted ${both}/${n}; none ${none}; refused one landed ${lost}`;
  };
  found['two conditional writes at once (20 KB)'] = await race(
    40,
    'match',
    'x'.repeat(20_000),
  );
  found['two conditional writes at once (2 MB)'] = await race(
    15,
    'match',
    'x'.repeat(2_000_000),
  );
  found['two creations at once (20 KB)'] = await race(40, 'create', 'x'.repeat(20_000));
  // --- same tag for two texts written within a moment
  let same = 0;
  for (let i = 0; i < 30; i++) {
    await put('tag', `A${i}`);
    const t1 = await tagOf('tag');
    await put('tag', `B${i}`);
    const t2 = await tagOf('tag');
    if (t1 === t2) same++;
  }
  found['same tag for two quick writes of equal length'] = `${same}/30`;
  // --- half an upload
  await put('half', 'the old text');
  const { hostname, port, pathname } = new URL(dir);
  const during = [];
  await new Promise((done) => {
    const req = http.request({
      hostname,
      port,
      path: `${pathname}half`,
      method: 'PUT',
      headers: { Authorization: auth, 'Content-Length': 400_000 },
    });
    req.on('error', () => done());
    req.on('close', () => done());
    req.write('y'.repeat(200_000));
    setTimeout(async () => {
      const r = await ask('GET', 'half').catch((e) => ({ text: '', status: String(e) }));
      during.push(
        r.text === 'the old text' ? 'old text' : `${r.status}, ${r.text.length} bytes`,
      );
      req.destroy();
    }, 600);
  });
  await sleep(1500);
  const after = await ask('GET', 'half');
  found['read during an upload'] = during[0];
  found['after an upload that broke off'] =
    after.text === 'the old text'
      ? 'old text'
      : `${after.status}, ${after.text.length} bytes`;
  // --- listing
  let late = 0;
  for (let i = 0; i < 40; i++) {
    await put(`list-${i}`, 'x');
    if (
      !(await ask('PROPFIND', '', { headers: { Depth: '1' } })).text.includes(
        `list-${i}<`,
      )
    )
      late++;
  }
  found['new file missing in the next listing'] = `${late}/40`;
  await fetch(dir, { method: 'DELETE', headers: { Authorization: auth } });
};
console.log('server,question,answer');
await Promise.all(servers.map(probe));
process.exit(0);

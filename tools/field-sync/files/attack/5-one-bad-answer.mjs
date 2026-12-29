// The phone was used for two weeks while the desktop was off, and then it broke. The desktop starts,
// and one single download of the large file fails (404, a login page, or cut off).
//   node 5-one-bad-answer.mjs [404|html|cut]
import { dev, main, out, bulk, count, headOf, baseName, Cloud, later } from './lib.mjs';
const how = process.argv[2] ?? 'cut';
await main(async () => {
  const cloud = new Cloud('dropbox');
  cloud.latency = [1, 3];
  const desktop = await dev('desktop', { cloud });
  const phone = await dev('phone', { cloud, isMeaningful: false });
  desktop.add('common');
  await desktop.sync();
  await phone.sync();
  await desktop.sync();
  bulk(phone, 'phone work');
  await phone.sync(); // goes into a base
  // The phone is gone. Only the files have its work.
  const folder = { get: (n) => [...cloud.files].find(([k]) => k.endsWith(n))[1].text };
  out(`  base in use: ${headOf(folder).base.slice(0, 6)}`);
  let bad = 0;
  desktop.fetch = async (url, init) => {
    const arg = new Headers(init?.headers).get('dropbox-api-arg') ?? '';
    if (/download$/.test(url) && /field-sync-base/.test(arg) && !bad++) {
      const r = await cloud.fetch(url, init);
      if (how === '404')
        return new Response(
          '{"error_summary":"path/not_found/","error":{".tag":"path","path":{".tag":"not_found"}}}',
          { status: 409, headers: { 'content-type': 'application/json' } },
        );
      const text = await r.text();
      return new Response(
        how === 'html'
          ? '<html><body>Log in to this wifi</body></html>'
          : text.slice(0, -5000),
        { status: 200, headers: r.headers },
      );
    }
    return cloud.fetch(url, init);
  };
  desktop.connect();
  const first = await desktop.sync().then(
    () => 'ok',
    (e) => e.name,
  );
  for (let i = 0; i < 4; i++) await desktop.sync();
  const fresh = await dev('new phone', { cloud, isMeaningful: false });
  await fresh.sync();
  await desktop.sync();
  out(
    `  first sync of the desktop: ${first}, bad answers: ${bad > 0 ? 1 : 0}, downloads of the base tried: ${bad}`,
  );
  out(
    `LOST of 90 tasks: desktop lacks ${90 - count(desktop, 'phone work')}, new phone lacks ${90 - count(fresh, 'phone work')}`,
  );
});

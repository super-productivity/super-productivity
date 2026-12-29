// Random sequences: nothing is ever deleted by a person, so every task has to be everywhere at the end.
//   node fuzz-sequences.mjs <seed> <runs> <steps> [shared|copies] [--force] [--trace]
import { dev, main, out, bulk, titles, later, err, headOf } from './lib.mjs';
import { rng } from '../../review/fuzz-lib.mjs';
const [seed = '1', runs = '4', steps = '40', kind = 'shared'] = process.argv
  .slice(2)
  .filter((a) => !a.startsWith('--'));
const has = (x) => process.argv.includes(x);
await main(async () => {
  let bad = 0;
  for (
    let run = +(process.argv.find((a) => a.startsWith('--from='))?.slice(7) ?? 0);
    run < +runs;
    run++
  ) {
    const R = rng(+seed * 1000 + run);
    const pick = (a) => a[Math.floor(R() * a.length)];
    const shared = new Map();
    const ds = [];
    let key;
    const keys = [undefined];
    let n = 0;
    const log = [];
    const made = new Set();
    const newDev = async () => {
      const folder = kind === 'shared' ? shared : new Map(ds[0]?.folder ?? []);
      const d = await dev(`${seed}-${run}-${ds.length}`, {
        folder,
        isMeaningful: false,
        key,
      });
      d.at = new Map();
      ds.push(d);
    };
    for (let i = 0; i < 3; i++) await newDev();
    const sync = async (d) => {
      let r = await err(d.sync());
      // The person tries every password there ever was, or turns encryption off.
      for (const k of [key, ...keys])
        if (/Decrypt|Plaintext/.test(r)) {
          d.key = k;
          d.connect();
          r = await err(d.sync());
        }
      return r;
    };
    // The newest copy of every file goes to everybody; deleted ones go everywhere.
    const copy = (from = pick(ds)) => {
      if (kind === 'shared') return;

      for (const d of ds)
        if (d !== from) {
          for (const [f, t] of from.folder) d.folder.set(f, t);
        }
    };
    for (const d of [...ds, ...ds]) {
      await sync(d);
      copy();
    }
    const snaps = [];
    for (let s = 0; s < +steps; s++) {
      const d = pick(ds);
      const x = R();
      let what;
      if (x < 0.3) {
        const t = `t${++n}`;
        d.add(t);
        made.add(t);
        what = `add ${t}`;
      } else if (x < 0.36) {
        const t = `b${++n}`;
        bulk(d, t, 70);
        for (let i = 0; i < 70; i++) made.add(`${t} ${i}`);
        what = `bulk ${t}`;
      } else if (x < 0.62) what = `sync ${await sync(d)}`;
      else if (x < 0.68) {
        copy();
        what = 'copy';
      } else if (x < 0.72) {
        snaps.push(new Map(d.folder));
        what = 'snapshot';
      } else if (x < 0.76 && snaps.length) {
        const o = pick(snaps);
        d.folder.clear();
        for (const [f, t] of o) d.folder.set(f, t);
        what = 'restore old copy';
      } else if (x < 0.79) {
        const f = pick([...d.folder.keys()]);
        if (f) d.folder.delete(f);
        what = `delete ${f}`;
      } else if (x < 0.82) {
        const f = pick([...d.folder.keys()]);
        if (f)
          d.folder.set(
            f,
            d.folder.get(f).slice(0, Math.floor(R() * d.folder.get(f).length)),
          );
        what = `truncate ${f}`;
      } else if (x < 0.85) {
        d.folder.clear();
        what = 'empty the folder';
      } else if (x < 0.9) {
        later(R() * 9 * 86_400_000);
        what = 'days go by';
      } else if (x < 0.94) {
        await d.restart();
        what = 'restart';
      } else if (x < 0.98) {
        const r = await sync(d);
        if (r === 'ok') {
          key = d.key ? undefined : `k${n}`;
          keys.push(key);
          d.key = key;
          d.connect();
          await err(d.sync({ isReplacing: true }));
        }
        what = `encryption ${key ? 'on' : 'off'} ${r}`;
      } else if (has('--force')) {
        await err(d.useThisDevice());
        what = 'use this device';
      }
      log.push(
        `${ds.indexOf(d)} ${what}  [${ds.map((x) => titles(x.app).length + '/' + (x.app.rows.store.life ?? '').slice(0, 5) + '/' + x.app.rows.store.dirty.size)}] ${
          shared.has('field-sync.json')
            ? (() => {
                try {
                  const h = headOf(shared);
                  return h.life.slice(0, 5) + ' ' + h.base?.slice(0, 4);
                } catch {
                  return 'broken';
                }
              })()
            : 'no file'
        }`,
      );
    }
    const res = [];
    for (let i = 0; i < 6; i++) {
      later(11 * 60_000);
      for (const d of ds) {
        res.push(await sync(d));
        copy(d);
      }
    }
    await newDev();
    const j = await sync(ds.at(-1));
    const lost = [...made].filter((t) => ds.some((d) => !titles(d.app).includes(t)));
    const nowhere = [...made].filter((t) => ds.every((d) => !titles(d.app).includes(t)));
    if (lost.length || j !== 'ok') {
      bad++;
      out(
        `run ${run}: ${nowhere.length} of ${made.size} nowhere, ${lost.length} not everywhere, joined: ${j}; last: ${res.slice(-3)}`,
      );
      if (has('--trace'))
        out(
          'nowhere: ' + nowhere.slice(0, 9),
          JSON.stringify(ds[0].app.rows.store.rows.get('task:' + nowhere[0]) ?? 'no row'),
          '\n' + log.join('\n'),
        );
    }
  }
  out(`seed ${seed} ${kind}: ${bad} of ${runs} runs bad`);
});

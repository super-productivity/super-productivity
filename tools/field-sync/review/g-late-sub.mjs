import { out, run } from './lib.mjs';
import { replay, tree } from './replay.mjs';
run(async () => {
  const lines = `A addTask Trip in INBOX_PROJECT
A syncs
B syncs
B addSub Tickets to Trip
A archive Trip
A syncs
B syncs
B show 1
A syncs
A show 2
B archive Tickets
B show 3
B syncs
A syncs
A show 4
B news
B show 5
A show 5
C show 5
A closed and started
A show 6
B closed and started
B show 6
B news
A show 7
B show 7`.split('\n');
  const r = await replay(lines, { verbose: true, isFinal: true });
  out(r.found.join('\n'));
  for (const n of ['A', 'B', 'C']) out(n, tree(r.dev[n]));
  out(
    JSON.stringify(
      [...r.dev.A.rows.store.rows].filter(([id]) => /task:/.test(id)),
      null,
      0,
    ).slice(0, 1500),
  );
});

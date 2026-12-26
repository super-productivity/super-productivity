import {
  out,
  boot,
  close,
  newDisk,
  Server,
  providerOf,
  run,
  add,
  titles,
  wait,
} from './lib.mjs';
const short = (e) => `${e?.name}: ${e?.message}`.slice(0, 120);
run(async () => {
  const s = new Server();
  const [da, db, dc] = [newDisk(), newDisk(), newDisk()];
  const a = await boot(da, { name: 'A', hasMeaningful: () => false });
  let b = await boot(db, { name: 'B', hasMeaningful: () => false });
  const [pa, pb, pc] = [providerOf(s, 1), providerOf(s, 1), providerOf(s, 1)];
  const [sa, sb] = [a.syncService(), b.syncService()];
  const f = (id, children) => ({ id, k: 'f', name: id, isExpanded: true, children });
  const p = (id) => ({ id, k: 'p' });
  const mk = (id) =>
    a.dispatch(
      a.A.project.addProject({
        project: {
          ...a.D.project,
          id,
          title: id,
          taskIds: [],
          backlogTaskIds: [],
          noteIds: [],
        },
      }),
    );
  ['P1', 'P2', 'P3'].forEach(mk);
  a.dispatch(
    a.A.menu.updateProjectTree({
      tree: [
        f('F1', [p('P1')]),
        f('F2', [p('P2')]),
        f('F3', [p('P3')]),
        p('INBOX_PROJECT'),
      ],
    }),
  );
  await sa._exchange(pa);
  await sb._exchange(pb);
  const tree = (d) => {
    const w = (n) => (n.k === 'f' ? `${n.id}[${n.children.map(w)}]` : n.id);
    return d.state().menuTree.projectTree.map(w).join(' ');
  };
  out('both:', tree(a), '|', tree(b));
  a.dispatch(
    a.A.menu.updateProjectTree({
      tree: [
        f('F2', [p('P2'), f('F1', [p('P1')])]),
        f('F3', [p('P3')]),
        p('INBOX_PROJECT'),
      ],
    }),
  );
  await wait(5);
  b.dispatch(
    b.A.menu.updateProjectTree({
      tree: [
        f('F1', [p('P1'), f('F2', [p('P2')])]),
        f('F3', [p('P3')]),
        p('INBOX_PROJECT'),
      ],
    }),
  );
  out('before:', tree(a), '|', tree(b));
  for (const [n, x, y] of [
    ['A', sa, pa],
    ['B', sb, pb],
    ['A', sa, pa],
  ])
    await x._exchange(y).catch((e) => out(n, short(e)));
  out('after: ', tree(a), '|', tree(b));
  const c = await boot(dc, { name: 'C', hasMeaningful: () => false });
  await c.syncService()._exchange(pc);
  out('new:   ', tree(c));
  // three in a ring
  a.dispatch(
    a.A.menu.updateProjectTree({
      tree: [
        f('F1', [p('P1')]),
        f('F2', [p('P2')]),
        f('F3', [p('P3')]),
        p('INBOX_PROJECT'),
      ],
    }),
  );
  await sa._exchange(pa);
  await sb._exchange(pb);
  await c.syncService()._exchange(pc);
  out('flat:  ', tree(a), '|', tree(b), '|', tree(c));
  a.dispatch(
    a.A.menu.updateProjectTree({
      tree: [
        f('F2', [p('P2'), f('F1', [p('P1')])]),
        f('F3', [p('P3')]),
        p('INBOX_PROJECT'),
      ],
    }),
  );
  b.dispatch(
    b.A.menu.updateProjectTree({
      tree: [
        f('F1', [p('P1')]),
        f('F3', [p('P3'), f('F2', [p('P2')])]),
        p('INBOX_PROJECT'),
      ],
    }),
  );
  c.dispatch(
    c.A.menu.updateProjectTree({
      tree: [
        f('F1', [p('P1'), f('F3', [p('P3')])]),
        f('F2', [p('P2')]),
        p('INBOX_PROJECT'),
      ],
    }),
  );
  const sc = c.syncService();
  for (let i = 0; i < 2; i++)
    for (const [n, x, y] of [
      ['A', sa, pa],
      ['B', sb, pb],
      ['C', sc, pc],
    ])
      await x._exchange(y).catch((e) => out(n, short(e)));
  out('ring:  ', tree(a), '|', tree(b), '|', tree(c));
});

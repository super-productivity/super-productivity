/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { Browser, Page, test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Device, State } from '../../mcp-on-log/e2e/device';
import { MailboxAssistant, newAssistant, untilDone, wrongBeliefs } from './assistant';
// @ts-ignore plain JavaScript
import { MCP } from '../../mcp-on-log/client.mjs';

/** Attempts to break the trial. They print what happened and assert nothing. */
const DAY = 86_400_000;
const today = (plus = 0): string =>
  new Date(Date.now() + plus * DAY).toLocaleDateString('sv', {
    timeZone: 'Europe/Berlin',
  });
const say = (name: string, x: unknown): void =>
  console.log(`\n@@ ${name}: ${JSON.stringify(x)}`);
const setUp = async (
  browser: Browser,
  ...names: string[]
): Promise<[Device[], MailboxAssistant]> => {
  const user = await createTestUser(
    `atk-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
  );
  const devices: Device[] = [];
  for (const n of names) devices.push(await Device.create(browser, n, user));
  return [devices, await newAssistant(devices[0])];
};
const away = async (d: Device): Promise<void> => {
  await d.offline(true);
  await new Promise((r) => setTimeout(r, 4500));
};
const make = async (d: Device, ...tasks: any[]): Promise<string[]> =>
  (await d.do('create_tasks', { tasks })).results.map((t: any) => t.id);
const shiftClock = (page: Page, by: number): Promise<void> =>
  page.evaluate((ms) => {
    const w = window as any;
    const Real = (w.RealDate ??= Date);
    w.Date = class extends Real {
      constructor(...args: any[]) {
        super(...(args.length ? args : [Real.now() + ms]));
      }
      static now(): number {
        return Real.now() + ms;
      }
    };
  }, by);
const task = (s: State, id: string): any => s.task.entities[id];
const fresh = (d: Device): Promise<void> =>
  d.page.evaluate(() => (window as any).sp.get('AgentMailboxService').leaveCopy());

test('late requests against what the person did', async ({ browser }) => {
  const [[phone], assistant] = await setUp(browser, 'phone');
  const [plan, attach, gone, chain, arch, twoTimes, tagged] = await make(
    phone,
    { title: 'plan' },
    { title: 'attach' },
    { title: 'gone' },
    { title: 'chain' },
    { title: 'arch' },
    { title: 'twoTimes' },
    { title: 'tagged' },
  );
  const [p, q, r] = [
    (await phone.do('change_project', { title: 'P' })).id,
    (await phone.do('change_project', { title: 'Q' })).id,
    (await phone.do('change_project', { title: 'R' })).id,
  ];
  const [t1, t2] = [
    (await phone.do('change_tag', { title: 'T1' })).id,
    (await phone.do('change_tag', { title: 'T2' })).id,
  ];
  const n = (await phone.do('notes', { content: 'loose', isPinnedToToday: true })).id;
  await phone.sync();
  await fresh(phone);
  await away(phone);

  const ask = (t: string, a: any): Promise<any> => assistant.do(t, a);
  const edit = (id: string, c: any): Promise<any> =>
    ask('edit_tasks', { tasks: [{ id, ...c }] });
  await edit(plan, { deadlineDay: today(9) });
  await edit(plan, { dueDay: today(2) });
  await ask('delete_tasks', { ids: [attach] });
  await ask('change_project', { id: p, isDelete: true });
  await ask('notes', { id: n, projectId: q });
  await edit(gone, { tagIds: [t1] });
  await edit(tagged, { tagIds: ['TODAY'] });
  await ask('create_tasks', { tasks: [{ title: 'made with TODAY', tagIds: ['TODAY'] }] });
  await ask('archive_tasks', { ids: [arch] });
  await ask('change_tag', { id: t2, isDelete: true });
  const first = await edit(chain, { title: 'chain b' });
  await edit(chain, { title: 'chain c' });
  await ask('waiting_requests', { cancel: [first.request] });

  // The person, before any of that is carried out.
  await phone.do('edit_tasks', { tasks: [{ id: plan, dueDay: today(3) }] });
  await phone.page.evaluate(
    (id) =>
      (window as any).sp.get('TaskService').update(id, {
        attachments: [
          { id: 'att', type: 'LINK', path: 'https://x.test/contract', title: 'contract' },
        ],
      }),
    attach,
  );
  await phone.do('notes', { content: 'written by the person since', projectId: p });
  await phone.do('change_project', { id: p, title: 'P, still needed' });
  await phone.do('notes', { id: n, projectId: r });
  await phone.do('change_tag', { id: t1, isDelete: true });
  await phone.do('create_tasks', {
    tasks: [{ title: 'new open subtask', parentId: arch }],
  });
  await phone.do('change_tag', { id: t2, title: 'T2 renamed' });
  await phone.do('edit_tasks', { tasks: [{ id: twoTimes, tagIds: [t2] }] });
  const mine = await phone.state();
  await phone.offline(false);
  await untilDone(assistant, [phone]);
  const s = await phone.state();
  await fresh(phone);
  say('requests', [
    t1 && { plan, attach, gone, chain, arch, n, p, t1, t2 },
    assistant.heard
      .filter((h) => h.answer.earlierRequests || h.answer.problems)
      .map((h) => h.answer.earlierRequests ?? h.answer.problems),
  ]);
  say('plan: person', [mine.task.entities[plan].dueDay, 'now', task(s, plan).dueDay]);
  say('task with a new attachment', task(s, attach)?.title ?? 'DELETED');
  say('project P', s.project.entities[p]?.title ?? 'DELETED');
  say(
    'notes',
    Object.values<any>(s.note.entities).map((x) => [
      x.content,
      x.projectId === q
        ? 'Q (assistant)'
        : x.projectId === r
          ? 'R (person)'
          : x.projectId,
    ]),
  );
  say('tag that is gone', [task(s, gone).tagIds, !!s.tag.entities[t1]]);
  say('TODAY as a tag', [
    task(s, tagged).tagIds,
    Object.values<any>(s.task.entities).find((x) => x.title === 'made with TODAY'),
  ]);
  say('arch', task(s, arch)?.title ?? 'ARCHIVED with its new subtask');
  say('T2', [s.tag.entities[t2]?.title ?? 'DELETED', task(s, twoTimes).tagIds]);
  say('chain', task(s, chain).title);

  // An answer that gets lost, and the same call again.
  const c = new AbortController();
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'track_time', arguments: { id: twoTimes, duration: 3_600_000 } },
  });
  const send = (signal?: AbortSignal): Promise<any> =>
    fetch(`${MCP}/mcp`, {
      method: 'POST',
      signal,
      body,
      headers: { authorization: `Bearer ${assistant.token}` },
    }).then(
      (x) => x.json(),
      (e) => e.name,
    );
  setTimeout(() => c.abort(), 120);
  say('lost', await send(c.signal));
  await new Promise((x) => setTimeout(x, 300));
  say('again', (await send()).result?.structuredContent);
  await untilDone(assistant, [phone]);
  say(
    'time, asked for 1 hour',
    task(await phone.state(), twoTimes).timeSpent / 3_600_000,
  );
  say('beliefs', wrongBeliefs(await assistant.state(), await phone.state()));
  await phone.close();
});

test('a repeating task of the new day', async ({ browser }) => {
  const user = await createTestUser(`atk-${Date.now()}`);
  const phone = await Device.create(browser, 'phone', user);
  await shiftClock(phone.page, -DAY);
  await phone.page.waitForTimeout(2500);
  const [daily, two] = await make(phone, { title: 'daily' }, { title: 'daily2' });
  for (const taskId of [daily, two])
    await phone.do('repeating_tasks', {
      settings: { taskId, quickSetting: 'DAILY', startDate: today(-1) },
    });
  await phone.sync();
  const assistant = await newAssistant(phone);
  await away(phone);
  const seen = (await assistant.do('find_tasks', { tagId: 'TODAY' })).tasks;
  say('sees', seen);
  const [a, b] = seen.map((t: any) => t.id);
  await assistant.do('delete_tasks', { ids: [a] });
  await assistant.do('track_time', { id: b, duration: 3_600_000 });
  await shiftClock(phone.page, 0);
  await phone.offline(false);
  await untilDone(assistant, [phone]);
  await phone.page.waitForTimeout(5000);
  await phone.do('start_day', {});
  await assistant.do('find_tasks', {});
  say(
    'told',
    assistant.heard
      .filter((h) => h.answer.earlierRequests)
      .map((h) => h.answer.earlierRequests),
  );
  const s = await phone.state();
  say('deleted one', [a, task(s, a)?.title ?? 'gone', 'time', task(s, b)?.timeSpent]);
  await phone.close();
});

test('a computer that was offline longer', async ({ browser }) => {
  const [[phone, computer], assistant] = await setUp(browser, 'phone', 'computer');
  const [a, b, c, d] = await make(
    phone,
    { title: 'a' },
    { title: 'b' },
    { title: 'c' },
    { title: 'd' },
  );
  await phone.sync();
  await computer.sync();
  await fresh(phone);
  await computer.offline(true);
  await computer.do('edit_tasks', { tasks: [{ id: a, title: 'a by the person' }] });
  await computer.do('edit_tasks', {
    tasks: [{ id: b, notes: 'long text of the person' }],
  });
  await computer.do('track_time', { id: c, duration: 3_600_000 });
  await computer.do('edit_tasks', { tasks: [{ id: d, notes: 'notes of the person' }] });
  await computer.page.waitForTimeout(1500);
  say('answers', [
    await assistant.do('edit_tasks', { tasks: [{ id: a, title: 'a by the assistant' }] }),
    await assistant.do('delete_tasks', { ids: [b] }),
    await assistant.do('track_time', { id: c, duration: 60_000, isSet: true }),
    await assistant.do('edit_tasks', {
      tasks: [{ id: d, notes: 'notes of the assistant' }],
    }),
  ]);
  await computer.offline(false);
  await untilDone(assistant, [phone, computer, phone]);
  const s = await computer.state();
  say(
    'in the end',
    [a, b, c, d].map((id) => [
      task(s, id)?.title,
      task(s, id)?.notes,
      task(s, id)?.timeSpent,
    ]),
  );
  await phone.close();
  await computer.close();
});

test('what the preview promises', async ({ browser }) => {
  const [[phone], assistant] = await setUp(browser, 'phone');
  const [parent, moved, late, old] = await make(
    phone,
    { title: 'parent' },
    { title: 'moved' },
    { title: 'late', dueDay: today() },
    { title: 'undone' },
  );
  const [sub, sub2] = await make(
    phone,
    { title: 'sub', parentId: parent },
    { title: 'sub of moved', parentId: moved },
  );
  const pr = (await phone.do('change_project', { title: 'P' })).id;
  await phone.do('create_tasks', { tasks: [{ title: 'in P', projectId: pr }] });
  await phone.do('notes', { content: 'note in P', projectId: pr });
  await phone.sync();
  await fresh(phone);
  await away(phone);
  const edit = (id: string, c: any): Promise<any> =>
    assistant.do('edit_tasks', { tasks: [{ id, ...c }] });
  await edit(parent, { isDone: true });
  await edit(moved, { dueDay: today() });
  await edit(late, { dueWithTime: Date.now() + 2 * DAY });
  await assistant.do('archive_tasks', { ids: [old] });
  await assistant.do('change_project', { id: pr, isDelete: true });
  await assistant.do('create_tasks', {
    tasks: [
      { title: 'with deadline today', deadlineDay: today() },
      { title: 'sub timed', parentId: parent, dueWithTime: Date.now() + DAY },
    ],
  });
  await edit(sub2, { isDone: true });
  const seen = await assistant.state();
  await phone.offline(false);
  await untilDone(assistant, [phone]);
  const s = await phone.state();
  say('sub', [sub, task(s, sub)?.isDone]);
  say('preview against what happened', wrongBeliefs(seen, s));
  await phone.close();
});

test('silly values', async ({ browser }) => {
  const [[phone], assistant] = await setUp(browser, 'phone');
  const [a, b, c, d] = await make(
    phone,
    { title: 'a' },
    { title: 'b' },
    { title: 'c' },
    { title: 'd' },
  );
  await phone.sync();
  await fresh(phone);
  const errors: string[] = [];
  phone.page.on('pageerror', (e) => errors.push(e.message));
  phone.page.on(
    'console',
    (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)),
  );
  const edit = (id: string, x: any): Promise<any> =>
    assistant.do('edit_tasks', { tasks: [{ id, ...x }] }).catch((e: Error) => e.message);
  say('answers', [
    await edit(d, { title: '' }),
    await assistant.do('archive_tasks', { ids: [d, d] }).catch((e: Error) => e.message),
    await edit(b, { timeEstimate: 1e300 }),
    await edit(a, { dueWithTime: 9e15 }),
    await edit(c, { title: 'still working?' }),
    await assistant.do('start_day', {}).catch((e: Error) => e.message),
    await assistant
      .do('create_tasks', { tasks: [{ title: 'after' }] })
      .catch((e: Error) => e.message),
  ]);
  const names = (): Promise<any> =>
    phone.page.evaluate(() =>
      Object.values<any>(
        (window as any).sp.get('StateSnapshotService').getStateSnapshot().task.entities,
      ).map((t) => [t.title, t.dueWithTime, t.timeEstimate]),
    );
  say('in the store', await names());
  say(
    'saving',
    await phone.state().then(
      () => 'works',
      (e: Error) => e.message.slice(0, 160),
    ),
  );
  // The person goes on working.
  await phone.page
    .evaluate(() =>
      (window as any).sp.get('TaskService').add('typed by the person afterwards'),
    )
    .catch((e: Error) => say('adding a task', e.message.slice(0, 200)));
  await phone.page.waitForTimeout(3000);
  say('in the store', await names());
  await phone.page.screenshot({ path: '.tmp/attack/silly1.png' });
  errors.length = 0;
  await phone.page.reload();
  await phone.page.waitForTimeout(10_000);
  say('after a reload', [
    (await phone.page.locator('body').innerText()).slice(0, 700),
    [...new Set(errors.map((e) => e.slice(0, 120)))].slice(0, 8),
  ]);
  await phone.page.screenshot({ path: '.tmp/attack/silly2.png' });
  await new Promise((r) => setTimeout(r, 3000));
  say('told', [
    await assistant
      .do('find_tasks', { includeDone: true })
      .catch((e: Error) => e.message),
    await assistant.waiting(),
  ]);
  await phone.close();
});

/** Needs MCP_LEASE=5000. */
test('the phone did it but could not report it; the person goes on at the computer', async ({
  browser,
}) => {
  const [[phone, computer], assistant] = await setUp(browser, 'phone', 'computer');
  const [a, r, old] = await make(phone, { title: 'a' }, { title: 'r' }, { title: 'old' });
  await phone.sync();
  await phone.do('archive_tasks', { ids: [old] });
  await phone.sync();
  await computer.sync();
  await phone.page.evaluate(() => localStorage.removeItem('sp-agent-mailbox-sent'));
  await fresh(phone);
  let isHeld = true;
  await computer.page.route('**/app/claim', (x) => (isHeld ? x.abort() : x.continue()));
  await phone.page.route('**/app/done', (x) => x.abort());
  const asked = await Promise.all([
    assistant.do('create_tasks', { tasks: [{ title: 'made by the assistant' }] }),
    assistant.do('edit_tasks', { tasks: [{ id: a, title: 'a2' }] }),
    assistant.do('repeating_tasks', { settings: { taskId: r, quickSetting: 'DAILY' } }),
    assistant.do('restore_tasks', { ids: [old] }),
  ]);
  say(
    'asked',
    asked.map((x) => x.status),
  );
  await phone.offline(true);
  await computer.sync();
  const s1 = await computer.state();
  const made = Object.values<any>(s1.task.entities).find(
    (t) => t.title === 'made by the assistant',
  );
  say('the computer has', [
    made?.title,
    task(s1, a).title,
    Object.keys(s1.taskRepeatCfg.entities).length,
    !!task(s1, old),
  ]);
  await computer.do('delete_tasks', { ids: [made.id] });
  await computer.do('edit_tasks', { tasks: [{ id: a, title: 'a' }] });
  await computer.do('archive_tasks', { ids: [old] });
  await computer.sync();
  isHeld = false;
  await untilDone(assistant, [computer]);
  await assistant.do('find_tasks', {});
  const s = await computer.state();
  say('deleted, renamed back, archived again by the person; now', [
    task(s, made.id)?.title ?? 'gone',
    task(s, a).title,
    task(s, old) ? 'back in the list' : 'archived',
  ]);
  say(
    'told',
    assistant.heard
      .filter((h) => h.answer.earlierRequests)
      .map((h) => h.answer.earlierRequests),
  );
  await computer.close();
  await phone.close();
});

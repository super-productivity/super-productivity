/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { appendFileSync } from 'node:fs';
import { Browser, expect, Page, test } from '@playwright/test';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  TestUser,
} from '../../../e2e/utils/supersync-helpers';
import { Device, State } from '../../mcp-on-log/e2e/device';
import { differences, factsOf } from '../../mcp-on-log/e2e/facts';
import { MailboxAssistant, untilDone, wrongBeliefs } from './assistant';

/** What can go wrong between a request and the moment an app carries it out. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const user = (): Promise<TestUser> =>
  createTestUser(`extra-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
const tasksOf = (state: State): any[] => Object.values(state.task.entities);
const named = (state: State, title: string): any[] =>
  tasksOf(state).filter((t) => t.title === title);
const today = (plus = 0): string =>
  new Date(Date.now() + plus * DAY).toLocaleDateString('sv', {
    timeZone: 'Europe/Berlin',
  });
const total = (state: State, title: string): number =>
  named(state, title).reduce((n, t) => n + t.timeSpent, 0);

/** What the app takes for now. Its timers go on as they are. */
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

/** All devices and a new one agree, and so does the assistant. */
const agree = async (
  browser: Browser,
  account: TestUser,
  assistant: MailboxAssistant,
  devices: Device[],
): Promise<State> => {
  await untilDone(assistant, devices);
  const fresh = await Device.create(browser, 'fresh', account);
  try {
    await untilDone(assistant, [...devices, fresh]);
    const states = await Promise.all([...devices, fresh].map((d) => d.state()));
    const facts = states.map((s) => factsOf(s));
    const differ = facts
      .slice(1)
      .flatMap((f) => differences(facts[0], f))
      .filter((d) => !/doneOn|\.taskIds|planner/.test(d));
    expect.soft(differ, 'devices differ').toEqual([]);
    await fresh.page.evaluate(() =>
      (window as any).sp.get('AgentMailboxService').leaveCopy(),
    );
    expect
      .soft(wrongBeliefs(await assistant.state(), states[0]), 'wrong beliefs')
      .toEqual([]);
    return states[0];
  } finally {
    await fresh.close();
  }
};
const note = (name: string, assistant: MailboxAssistant): void =>
  appendFileSync(
    process.env.OUT ?? '.tmp/mailbox-extra.jsonl',
    `${JSON.stringify({ name, heard: assistant.heard })}\n`,
  );
const close = (...devices: Device[]): Promise<unknown> =>
  Promise.all(devices.map((d) => d.close().catch(() => undefined)));

test('all devices off for a day, then phone and computer at the same moment', async ({
  browser,
}) => {
  const account = await user();
  const phone = await Device.create(browser, 'phone', account);
  const computer = await Device.create(browser, 'computer', account);
  // The devices live a day behind until they are switched on again.
  for (const d of [phone, computer]) await shiftClock(d.page, -DAY);
  await phone.page.waitForTimeout(2500);
  const made = await phone.do('create_tasks', {
    tasks: [{ title: 'a' }, { title: 'daily' }, { title: 'planned', dueDay: today() }],
  });
  const [a, daily] = made.results.map((t: any) => t.id);
  await phone.do('repeating_tasks', {
    settings: { taskId: daily, quickSetting: 'DAILY', startDate: today(-1) },
  });
  await phone.sync();
  await computer.sync();
  const assistant = await MailboxAssistant.create(phone);
  for (const d of [phone, computer]) await d.offline(true);
  await new Promise((r) => setTimeout(r, 4500));

  const plan = await assistant.do('find_tasks', { tagId: 'TODAY' });
  const titles = plan.tasks.map((t: any) => t.title).sort();
  expect(titles, 'the plan for the new day').toEqual(['daily', 'planned']);
  const coming = plan.tasks.find((t: any) => t.title === 'daily');
  expect(coming.isNotAddedYet).toBe(true);
  await assistant.do('track_time', { id: a, duration: HOUR });
  await assistant.do('create_tasks', {
    tasks: [{ title: 'new1' }, { title: 'new2', dueDay: today() }],
  });
  await assistant.do('edit_tasks', {
    tasks: [
      { id: coming.id, isDone: true },
      { id: a, title: 'a2' },
    ],
  });
  await assistant.do('notes', { content: 'n', isPinnedToToday: true });
  await assistant.do('repeating_tasks', {
    settings: { taskId: a, quickSetting: 'DAILY' },
  });
  expect((await assistant.waiting()).length).toBe(5);

  for (const d of [phone, computer]) await shiftClock(d.page, 0);
  await Promise.all([phone.offline(false), computer.offline(false)]);
  const state = await agree(browser, account, assistant, [phone, computer]);
  note('a day off', assistant);
  expect(total(state, 'a2')).toBe(HOUR);
  expect(named(state, 'new1').length).toBe(1);
  expect(named(state, 'new2').length).toBe(1);
  expect(Object.values(state.note.entities).length).toBe(1);
  expect(Object.values(state.taskRepeatCfg.entities).length).toBe(2);
  expect(state.task.entities[coming.id].isDone).toBe(true);
  await close(phone, computer);
});

test('requests that build on each other', async ({ browser }) => {
  const account = await user();
  const phone = await Device.create(browser, 'phone', account);
  const assistant = await MailboxAssistant.create(phone);
  await phone.offline(true);
  await new Promise((r) => setTimeout(r, 4500));
  const project = (await assistant.do('change_project', { title: 'P' })).ids[0];
  const tag = (await assistant.do('change_tag', { title: 'T' })).ids[0];
  const [x, y] = (
    await assistant.do('create_tasks', {
      tasks: [{ title: 'x', projectId: project, tagIds: [tag] }, { title: 'y' }],
    })
  ).ids;
  const [x1] = (
    await assistant.do('create_tasks', { tasks: [{ title: 'x1', parentId: x }] })
  ).ids;
  await assistant.do('edit_tasks', { tasks: [{ id: x1, isDone: true }] });
  await assistant.do('edit_tasks', { tasks: [{ id: x, title: 'x!', isDone: true }] });
  await assistant.do('track_time', { id: x1, duration: HOUR });
  await assistant.do('track_time', { id: x1, duration: HOUR });
  await assistant.do('archive_tasks', { ids: [x] });
  await assistant.do('edit_tasks', { tasks: [{ id: y, dueDay: today(1) }] });
  await assistant.do('edit_tasks', { tasks: [{ id: y, projectId: project }] });
  await assistant.do('restore_tasks', { ids: [x] });
  await assistant.do('edit_tasks', { tasks: [{ id: x, title: 'x?' }] });
  const { ids } = await assistant.do('create_tasks', { tasks: [{ title: 'z' }] });
  await assistant.do('edit_tasks', { tasks: [{ id: ids[0], notes: 'zz' }] });
  await assistant.do('delete_tasks', { ids });
  const seen = await assistant.state();
  await phone.offline(false);
  const state = await agree(browser, account, assistant, [phone]);
  note('chain', assistant);
  expect
    .soft(wrongBeliefs(seen, state), 'what it saw before is what happened')
    .toEqual([]);
  expect(named(state, 'x?')).toMatchObject([
    { id: x, projectId: project, tagIds: [tag], subTaskIds: [x1] },
  ]);
  expect(total(state, 'x1')).toBe(2 * HOUR);
  expect(named(state, 'y')).toMatchObject([{ projectId: project, dueDay: today(1) }]);
  expect(named(state, 'z')).toEqual([]);
  const problems = assistant.heard.flatMap(
    ({ answer }) =>
      answer.problems ?? answer.earlierRequests?.flatMap((r: any) => r.problems) ?? [],
  );
  expect(problems).toEqual([]);
  await close(phone);
});

for (const isOpen of [true, false])
  test(`100 requests at once, the app is ${isOpen ? 'open' : 'off'}`, async ({
    browser,
  }) => {
    const account = await user();
    const phone = await Device.create(browser, 'phone', account);
    const made = await phone.do('create_tasks', { tasks: [{ title: 'one' }] });
    const id = made.results[0].id;
    const assistant = await MailboxAssistant.create(phone);
    if (!isOpen) {
      await phone.offline(true);
      await new Promise((r) => setTimeout(r, 4500));
    }
    const from = Date.now();
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        i % 2
          ? assistant.do('create_tasks', { tasks: [{ title: `t${i}` }] })
          : assistant.do('track_time', { id, duration: 60_000 }),
      ),
    );
    const answered = Date.now() - from;
    const back = Date.now();
    if (!isOpen) await phone.offline(false);
    await untilDone(assistant, [phone]);
    const took = Date.now() - back;
    const state = await agree(browser, account, assistant, [phone]);
    note(`100 at once, open=${isOpen}, answers ${answered} ms, then ${took} ms`, {
      heard: [assistant.heard[0], assistant.heard.at(-1)],
    } as any);
    expect(tasksOf(state).filter((t) => /^t\d/.test(t.title)).length).toBe(50);
    expect(total(state, 'one')).toBe(50 * 60_000);
    await close(phone);
  });

test('the only open app is v20.4.0', async ({ browser }) => {
  const account = await user();
  const phone = await Device.create(browser, 'phone', account);
  const made = await phone.do('create_tasks', { tasks: [{ title: 'a' }] });
  const assistant = await MailboxAssistant.create(phone);
  await phone.offline(true);
  await new Promise((r) => setTimeout(r, 4500));
  const old = await createSimulatedClient(browser, 'http://127.0.0.1:4251', 'old', 'x');
  await old.sync.setupSuperSync(getSuperSyncConfig(account));
  await old.workView.addTask('from the old app');
  await old.sync.triggerSync();
  const seen = await assistant.do('find_tasks', {});
  expect(seen.hasNewerChanges).toBeTruthy();
  expect(JSON.stringify(seen.tasks)).not.toContain('from the old app');
  const asked = await assistant.do('edit_tasks', {
    tasks: [{ id: made.results[0].id, title: 'b' }],
  });
  expect(asked.status).toBe('waiting');
  await old.sync.triggerSync();
  expect((await assistant.waiting()).length).toBe(1);
  await phone.offline(false);
  const state = await agree(browser, account, assistant, [phone]);
  note('v20.4.0', assistant);
  expect(named(state, 'b').length).toBe(1);
  expect(JSON.stringify(state.task)).toContain('from the old app');
  await old.sync.triggerSync();
  await expect(old.page.locator('task').filter({ hasText: 'b' }).first()).toBeVisible();
  await closeClient(old);
  await close(phone);
});

/** Closes the app at a chosen moment, and opens it again with what it has saved. */
const reopen = async (device: Device): Promise<Page> => {
  const page = await device.client.context.newPage();
  await page.goto('http://127.0.0.1:4250/');
  await page.waitForFunction(() => !!(window as any).__e2eTestHelpers);
  return page;
};

for (const [moment, stop] of [
  ['right after it took the requests', 'claim'],
  ['in the middle of the changes', 'middle'],
  ['before it could report them', 'done'],
] as const)
  test(`the app is closed ${moment}`, async ({ browser }) => {
    const account = await user();
    const phone = await Device.create(browser, 'phone', account);
    const computer = await Device.create(browser, 'computer', account);
    const made = await phone.do('create_tasks', {
      tasks: [
        { title: 'clock' },
        ...Array.from({ length: 60 }, (_, i) => ({ title: `t${i}` })),
      ],
    });
    const [clock, ...ids] = made.results.map((t: any) => t.id);
    const assistant = await MailboxAssistant.create(phone);
    await phone.sync();
    await computer.sync();
    for (const d of [phone, computer]) await d.offline(true);
    await new Promise((r) => setTimeout(r, 4500));
    await assistant.do('track_time', { id: clock, duration: HOUR });
    await assistant.do('create_tasks', {
      tasks: Array.from({ length: 20 }, (_, i) => ({ title: `n${i}` })),
    });
    await assistant.do('edit_tasks', {
      tasks: ids.map((id: string, i: number) => ({
        id,
        title: `t${i} new`,
        isDone: true,
      })),
    });
    await assistant.do('archive_tasks', { ids: ids.slice(0, 10) });
    const closed = new Promise<void>((done) => {
      const end = (): void => void phone.page.close().then(done, done);
      if (stop === 'middle')
        phone.page
          .waitForFunction(
            () =>
              Object.values<any>(
                (window as any).sp.get('StateSnapshotService').getStateSnapshot().task
                  .entities,
              ).filter((t) => / new$/.test(t.title)).length > 20,
            undefined,
            { polling: 5 },
          )
          .then(end, end);
      else
        void phone.page.route(`**/app/${stop}`, async (route) => {
          if (stop === 'claim') await route.fetch();
          end();
        });
    });
    await phone.offline(false);
    await closed;
    const page = await reopen(phone);
    await untilDone(assistant, []);
    await computer.offline(false);
    await computer.sync();
    const state = await agree(browser, account, assistant, [computer]);
    note(`closed: ${stop}`, assistant);
    expect.soft(total(state, 'clock')).toBe(HOUR);
    expect(tasksOf(state).filter((t) => /^n\d/.test(t.title)).length).toBe(20);
    expect(tasksOf(state).filter((t) => / new$/.test(t.title)).length).toBe(50);
    await page.close();
    await close(phone, computer);
  });

/** Needs a server with MCP_LEASE=5000, or it takes two minutes. */
test('the phone did it, could not send it and is off; the computer takes over', async ({
  browser,
}) => {
  const account = await user();
  const phone = await Device.create(browser, 'phone', account);
  const computer = await Device.create(browser, 'computer', account);
  const made = await phone.do('create_tasks', {
    tasks: [{ title: 'clock' }, { title: 'a' }, { title: 'b' }],
  });
  const [clock, a, b] = made.results.map((t: any) => t.id);
  const assistant = await MailboxAssistant.create(phone);
  await phone.sync();
  await computer.sync();
  for (const d of [phone, computer]) await d.offline(true);
  await new Promise((r) => setTimeout(r, 4500));
  await assistant.do('track_time', { id: clock, duration: HOUR });
  await assistant.do('create_tasks', { tasks: [{ title: 'new' }] });
  await assistant.do('edit_tasks', { tasks: [{ id: a, title: 'a2' }] });
  await assistant.do('archive_tasks', { ids: [b] });
  // It gets the requests, and loses the network before it can send what it did.
  await phone.page.route('**/api/sync/ops**', (r) =>
    r.request().method() === 'POST' ? r.abort() : r.continue(),
  );
  await phone.offline(false);
  await phone.page.waitForFunction(
    () =>
      Object.values<any>(
        (window as any).sp.get('StateSnapshotService').getStateSnapshot().task.entities,
      ).some((t) => t.title === 'a2'),
    undefined,
    { timeout: 30_000 },
  );
  await phone.page.waitForTimeout(500);
  await phone.offline(true);
  await computer.offline(false);
  await untilDone(assistant, [computer], 150);
  await phone.page.unroute('**/api/sync/ops**');
  await phone.offline(false);
  await phone.page.waitForTimeout(3000);
  const state = await agree(browser, account, assistant, [phone, computer]);
  note('takeover', assistant);
  expect.soft(total(state, 'clock')).toBe(HOUR);
  expect(named(state, 'new').length).toBe(1);
  expect(named(state, 'a2').length).toBe(1);
  await close(phone, computer);
});

/* eslint-disable max-len -- code that runs in the page, as text */
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '../fixtures/supersync.fixture';
import {
  archiveDoneTasks,
  closeClient,
  createSimulatedClient,
  createTestUser,
  expandTask,
  getSuperSyncConfig,
  getTaskElement,
  markSubtaskDone,
  markTaskDone,
  markTaskDoneByKey,
  navigateToWorkView,
  type SimulatedE2EClient,
  waitForTask,
} from '../utils/supersync-helpers';
import { searchFor, searchResult } from '../utils/search-helpers';
import { waitForAppReady } from '../utils/waits';
import { ImportPage } from '../pages/import.page';

/**
 * What a review of the trial found (docs/plans/2026-12-26-field-sync-trial-review.md), in the
 * running app. The numbers are those of the review.
 */
type C = SimulatedE2EClient;
const js = <T>(c: C, code: string): Promise<T> => c.page.evaluate(code) as Promise<T>;
const SEEN = `(async () => {
  const state = globalThis.fieldSync ? (await fieldSync.diary.read()).state : await (async () => {
    let root; __e2eTestHelpers.store.subscribe((x) => (root = x)).unsubscribe();
    const empty = { ids: [], entities: {} };
    const db = await new Promise((r, j) => { const q = indexedDB.open('SUP_OPS'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
    const read = (n) => new Promise((r) => { if (!db.objectStoreNames.contains(n)) return r(empty); const q = db.transaction(n, 'readonly').objectStore(n).get('current'); q.onsuccess = () => r(q.result?.data?.task ?? empty); q.onerror = () => r(empty); });
    const [y, o] = [await read('archive_young'), await read('archive_old')];
    db.close();
    return { task: root.tasks, archiveYoung: { task: y }, archiveOld: { task: o } };
  })();
  const short = (t) => (t.title.match(/(Parent|Sub|New|Kitchen|Move|Other|Trip|Tickets|Afterwards|Written later)/) || [t.title])[0];
  const tree = (m) => m.ids.map((id) => m.entities[id]).map((t) =>
    (t.parentId ? '  under ' + (m.entities[t.parentId] ? short(m.entities[t.parentId]) : 'MISSING') + ': ' : '') + short(t) + (t.isDone ? ' [done]' : '') + (t.subTaskIds.length ? ' (' + t.subTaskIds.length + ' sub)' : '')).sort();
  return JSON.stringify({ list: tree(state.task), archive: [...tree(state.archiveYoung.task), ...tree(state.archiveOld.task)] });
})()`;
/** The tasks as every one of these devices shows them. */
const expectSeen = async (
  clients: C[],
  list: string[],
  archive: string[] = [],
): Promise<void> => {
  for (const c of clients)
    expect(JSON.parse(await js<string>(c, SEEN)), c.clientName).toEqual({
      list: [...list].sort(),
      archive: [...archive].sort(),
    });
};
const dispatch = (c: C, action: unknown): Promise<void> =>
  c.page.evaluate((a) => {
    (
      window as unknown as { __e2eTestHelpers: { store: { dispatch(x: unknown): void } } }
    ).__e2eTestHelpers.store.dispatch(a);
  }, action);
const idOf = (c: C, title: string): Promise<string> =>
  js<string>(
    c,
    `(() => { let id; __e2eTestHelpers.store.subscribe((s) => { id = Object.values(s.tasks.entities).find((t) => t.title.includes(${JSON.stringify(title)}))?.id; }).unsubscribe(); return id; })()`,
  );
const syncAll = async (...clients: C[]): Promise<void> => {
  for (const c of clients) await c.sync.syncAndWait();
};
const restart = async (c: C): Promise<void> => {
  await c.page.reload();
  await waitForAppReady(c.page);
};
const restore = async (c: C, title: string): Promise<void> => {
  await searchFor(c.page, title);
  await searchResult(c.page, title).first().waitFor();
  await c.page.keyboard.press('Shift+Enter');
  const dialog = c.page.locator('dialog-view-archived-task');
  await dialog.waitFor();
  await dialog.locator('.e2e-restore-archived-task').click();
  await c.page.locator('dialog-confirm [e2e="confirmBtn"]').click();
  await c.page.waitForURL(/tag\/TODAY\/tasks/);
  await c.page.waitForTimeout(800);
};
const FIVE_DAYS = 5 * 86400000;
const setUp = async (
  { browser, baseURL }: { browser: never; baseURL?: string },
  testRunId: string,
  names: string[],
): Promise<{ clients: C[]; join(name: string): Promise<C> }> => {
  const config = getSuperSyncConfig(await createTestUser(testRunId));
  const clients: C[] = [];
  const join = async (name: string): Promise<C> => {
    const c = await createSimulatedClient(browser, baseURL!, name, testRunId);
    clients.push(c);
    await c.sync.setupSuperSync(config);
    return c;
  };
  for (const n of names) await join(n);
  return { clients, join };
};
const end = async (clients: C[]): Promise<void> => {
  for (const c of clients) await closeClient(c).catch(() => undefined);
};

test('1 subtasks of a restored task', async ({ browser, baseURL, testRunId }) => {
  test.setTimeout(300000);
  const { clients, join } = await setUp(
    { browser: browser as never, baseURL },
    testRunId,
    ['A', 'B'],
  );
  const [a, b] = clients;
  const t = (n: string): string => `${n}-${testRunId}`;
  await a.workView.addTask(t('Parent'));
  await a.workView.addSubTask(getTaskElement(a, t('Parent')).first(), t('Sub'));
  await syncAll(a, b);
  await waitForTask(b.page, t('Parent'));
  await b.page.goto('about:blank');
  await expandTask(a, t('Parent')).catch(() => undefined);
  await markSubtaskDone(a, t('Sub'));
  await syncAll(a);
  await markTaskDoneByKey(a, t('Parent'));
  await syncAll(a);
  await archiveDoneTasks(a);
  await syncAll(a);
  await b.page.goto('/');
  await waitForAppReady(b.page);
  await syncAll(b);
  const archived = ['Parent [done] (1 sub)', '  under Parent: Sub [done]'];
  await expectSeen([a, b], [], archived);
  await restore(a, t('Parent'));
  await syncAll(a, b);
  const restored = ['Parent (1 sub)', '  under Parent: Sub [done]'];
  await expectSeen([a, b], restored);
  await b.page.waitForTimeout(6000);
  await restart(b);
  await expectSeen([b], restored);
  await navigateToWorkView(a);
  await a.workView.addTask(t('New'));
  await syncAll(a, b);
  await expectSeen([a, b], [...restored, 'New']);
  await restart(b);
  const c = await join('C');
  await syncAll(c);
  await expectSeen([b, c], [...restored, 'New']);
  await end(clients);
});

test('2 two tasks put into each other', async ({ browser, baseURL, testRunId }) => {
  test.setTimeout(300000);
  const { clients, join } = await setUp(
    { browser: browser as never, baseURL },
    testRunId,
    ['A', 'B'],
  );
  const [a, b] = clients;
  const t = (n: string): string => `${n}-${testRunId}`;
  for (const n of ['Kitchen', 'Move', 'Other']) await a.workView.addTask(t(n));
  await syncAll(a, b);
  await waitForTask(b.page, t('Kitchen'));
  const [kitchen, move] = [await idOf(a, 'Kitchen'), await idOf(a, 'Move')];
  for (const c of [a, b]) await c.context.setOffline(true);
  const nest = (c: C, taskId: string, targetParentId: string): Promise<void> =>
    dispatch(c, {
      type: '[Task Shared] convertToSubTask',
      taskId,
      targetParentId,
      afterTaskId: null,
      meta: { isPersistent: true, entityType: 'TASK', entityId: taskId, opType: 'UPD' },
    });
  await nest(a, kitchen, move);
  await nest(b, move, kitchen);
  await a.page.waitForTimeout(500);
  for (const c of [a, b]) await c.context.setOffline(false);
  await syncAll(a, b, a);
  await a.workView.addTask(t('Afterwards'));
  await syncAll(a, b);
  const list = ['Kitchen', 'Move', 'Other', 'Afterwards'];
  await expectSeen([a, b], list);
  await a.page.waitForTimeout(6000);
  await restart(a);
  await restart(b);
  const c = await join('C');
  await expectSeen([a, b, c], list);
  // Whoever puts it in order gets what they see.
  await nest(a, kitchen, move);
  await syncAll(a, b, c);
  await expectSeen(
    [a, b, c],
    ['  under Move: Kitchen', 'Move (1 sub)', 'Other', 'Afterwards'],
  );
  await end(clients);
});

test('3 a subtask added while its parent was archived', async ({
  browser,
  baseURL,
  testRunId,
}) => {
  test.setTimeout(300000);
  const { clients, join } = await setUp(
    { browser: browser as never, baseURL },
    testRunId,
    ['A', 'B'],
  );
  const [a, b] = clients;
  const t = (n: string): string => `${n}-${testRunId}`;
  for (const n of ['Trip', 'Other']) await a.workView.addTask(t(n));
  await syncAll(a, b);
  await waitForTask(b.page, t('Trip'));
  await b.context.setOffline(true);
  await b.workView.addSubTask(getTaskElement(b, t('Trip')).first(), t('Tickets'));
  await markTaskDone(a, t('Trip'));
  await archiveDoneTasks(a);
  await syncAll(a);
  await b.context.setOffline(false);
  await syncAll(b, a, b);
  await expectSeen([a, b], ['Tickets', 'Other'], ['Trip [done]']);
  const archiveInInbox = async (c: C, title: string): Promise<void> => {
    await c.workView.gotoInbox();
    await markTaskDoneByKey(c, title);
    const archive = c.page.locator('.e2e-move-done-to-archive').first();
    await archive.click();
    await c.page.waitForTimeout(1200);
  };
  await archiveInInbox(b, t('Tickets'));
  await syncAll(b, a, b);
  const archived = ['Trip [done]', 'Tickets [done]'];
  await expectSeen([a, b], ['Other'], archived);
  await navigateToWorkView(a);
  await a.workView.addTask(t('New'));
  await syncAll(a, b);
  const c = await join('C');
  await syncAll(c);
  await expectSeen([a, b, c], ['Other', 'New'], archived);
  await end(clients);
});

test('4 check() and then a restored task', async ({ browser, baseURL, testRunId }) => {
  test.setTimeout(240000);
  const { clients } = await setUp({ browser: browser as never, baseURL }, testRunId, [
    'A',
  ]);
  const [a] = clients;
  const t = (n: string): string => `${n}-${testRunId}`;
  await a.workView.addTask(t('Parent'));
  await a.workView.addSubTask(getTaskElement(a, t('Parent')).first(), t('Sub'));
  await expandTask(a, t('Parent')).catch(() => undefined);
  await markSubtaskDone(a, t('Sub'));
  await syncAll(a);
  await markTaskDoneByKey(a, t('Parent'));
  await archiveDoneTasks(a);
  await syncAll(a);
  expect(await js(a, 'fieldSync.check()')).toEqual([]);
  await restore(a, t('Parent'));
  await a.workView.addTask(t('Written later'));
  await a.page.waitForTimeout(6000);
  await restart(a);
  await expectSeen(
    [a],
    ['Parent (1 sub)', '  under Parent: Sub [done]', 'Written later'],
  );
  await end(clients);
});

test('7 the start of an avoid habit', async ({ browser, baseURL, testRunId }) => {
  test.setTimeout(240000);
  const { clients } = await setUp({ browser: browser as never, baseURL }, testRunId, [
    'A',
    'B',
  ]);
  const [a, b] = clients;
  const day = new Date(Date.now() - FIVE_DAYS).toISOString().slice(0, 10);
  const all = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, true]));
  const id = `smoke-${testRunId}`;
  await dispatch(a, {
    type: '[SimpleCounter] Add SimpleCounter',
    simpleCounter: {
      id,
      title: 'No smoking',
      isEnabled: true,
      icon: 'smoke_free',
      type: 'ClickCounter',
      isOn: false,
      isTrackStreaks: true,
      streakDirection: 'avoid',
      streakMinValue: 1,
      streakMode: 'specific-days',
      streakWeekDays: all,
      countOnDay: { [day]: 0 },
    },
    meta: {
      isPersistent: true,
      entityType: 'SIMPLE_COUNTER',
      entityId: id,
      opType: 'CRT',
    },
  });
  const start = `(() => { let r; __e2eTestHelpers.store.subscribe((s) => { r = s.simpleCounter.entities[${JSON.stringify(id)}]?.countOnDay; }).unsubscribe(); return r; })()`;
  await syncAll(a, b);
  await b.workView.addTask(`Something-${testRunId}`);
  await syncAll(b, a);
  for (const c of [a, b]) expect(await js(c, start), c.clientName).toEqual({ [day]: 0 });
  await end(clients);
});

test('8 taps on the habits page on two devices', async ({
  browser,
  baseURL,
  testRunId,
}) => {
  test.setTimeout(240000);
  const { clients, join } = await setUp(
    { browser: browser as never, baseURL },
    testRunId,
    ['A', 'B'],
  );
  const [a, b] = clients;
  const id = `water-${testRunId}`;
  const all = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, true]));
  await dispatch(a, {
    type: '[SimpleCounter] Add SimpleCounter',
    simpleCounter: {
      id,
      title: 'Water',
      isEnabled: true,
      icon: 'water_drop',
      type: 'ClickCounter',
      isOn: false,
      isTrackStreaks: true,
      streakMinValue: 8,
      streakMode: 'specific-days',
      streakWeekDays: all,
      countOnDay: {},
    },
    meta: {
      isPersistent: true,
      entityType: 'SIMPLE_COUNTER',
      entityId: id,
      opType: 'CRT',
    },
  });
  const seen = (c: C): Promise<[string, number]> =>
    js(
      c,
      `(() => { let r; __e2eTestHelpers.store.subscribe((s) => { const h = s.simpleCounter.entities[${JSON.stringify(id)}]; r = h && [h.title, Object.values(h.countOnDay).reduce((x, y) => x + y, 0)]; }).unsubscribe(); return r; })()`,
    );
  /** Today is the last day of the week that is shown. */
  const tap = async (c: C, from: number, times: number): Promise<void> => {
    await c.page.goto('/#/habits');
    const row = c.page.locator('.habit-row', { hasText: 'Water' });
    for (let i = 1; i <= times; i++) {
      await row.locator('.day-cell').last().click();
      await expect.poll(async () => (await seen(c))[1]).toBe(from + i);
    }
  };
  await tap(a, 0, 3);
  await syncAll(a, b);
  for (const c of [a, b]) await c.context.setOffline(true);
  await tap(a, 3, 2);
  await tap(b, 3, 1);
  // A new name beside it is another field.
  await dispatch(b, {
    type: '[SimpleCounter] Update SimpleCounter',
    simpleCounter: { id, changes: { title: 'Water or tea' } },
    meta: {
      isPersistent: true,
      entityType: 'SIMPLE_COUNTER',
      entityId: id,
      opType: 'UPD',
    },
  });
  for (const c of [a, b]) await c.context.setOffline(false);
  await syncAll(a, b, a);
  const c = await join('C');
  await syncAll(c);
  for (const device of [a, b, c])
    expect(await seen(device), device.clientName).toEqual(['Water or tea', 6]);
  await end(clients);
});

/** Runs once, when the first of several parts is on the server. */
const afterFirstPart = async (c: C, fn: () => Promise<boolean>): Promise<void> => {
  let state: 'before' | 'after' | 'over' = 'before';
  await c.page.route(/\/api\/field-sync/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (state === 'after') {
      if (await fn()) return route.abort();
      state = 'over';
    }
    const response = await route.fetch();
    const { landed } = (await response.json()) as { landed: number[] | null };
    if (state === 'before' && landed?.length === 0) state = 'after';
    return route.fulfill({ response });
  });
};
/** The usual test backup with 2,500 more tasks: more than one request can carry. */
const bigBackup = (): string => {
  const backup = JSON.parse(
    readFileSync(ImportPage.getFixturePath('test-backup.json'), 'utf8'),
  );
  const { task, project } = backup.data;
  for (let i = 0; i < 2500; i++) {
    const id = `big-${i}`.padEnd(21, 'x');
    const base = { ...task.entities['active-task-2'], dueDay: undefined };
    task.entities[id] = {
      ...base,
      id,
      title: `Big ${i}`,
      projectId: 'INBOX_PROJECT',
      subTaskIds: [],
      tagIds: [],
    };
    task.ids.push(id);
    project.entities['INBOX_PROJECT'].taskIds.push(id);
  }
  const file = test.info().outputPath('big-backup.json');
  writeFileSync(file, JSON.stringify(backup));
  return file;
};
const COUNT = `(() => { let r; __e2eTestHelpers.store.subscribe((s) => { const t = Object.values(s.tasks.entities); r = [/Unwanted/, /^Big /].map((x) => t.filter(({ title }) => x.test(title)).length); }).unsubscribe(); return r; })()`;
const expectCount = async (
  unwanted: number,
  big: number,
  ...clients: C[]
): Promise<void> => {
  for (const c of clients)
    await expect
      .poll(() => js(c, COUNT), { message: c.clientName, timeout: 40000 })
      .toEqual([unwanted, big]);
};

test('5 replacing a big account while another device is open', async ({
  browser,
  baseURL,
  testRunId,
}) => {
  test.setTimeout(400000);
  const config = getSuperSyncConfig(await createTestUser(testRunId));
  const b = await createSimulatedClient(browser as never, baseURL!, 'B', testRunId);
  const clients: C[] = [b];
  for (let i = 0; i < 4; i++) await b.workView.addTask(`Unwanted${i}-${testRunId}`);
  await b.sync.setupSuperSync(config);
  await syncAll(b);
  const a = await createSimulatedClient(browser as never, baseURL!, 'A', testRunId);
  clients.push(a);
  const page = new ImportPage(a.page);
  await page.navigateToImportPage();
  await page.importBackupFile(bigBackup());
  await a.page.waitForTimeout(3000);
  // B syncs while A is still sending: its own timer, a push or a change would do the same.
  let isBetween = false;
  await afterFirstPart(a, async () => {
    await syncAll(b);
    // Nothing has changed yet for anybody else.
    await expectCount(4, 0, b);
    isBetween = true;
    return false;
  });
  await a.sync.setupSuperSync({ ...config, waitForInitialSync: false });
  await a.sync.chooseSyncImportUseLocal({ timeout: 60000 });
  await expect.poll(() => isBetween, { timeout: 60000 }).toBe(true);
  await a.page.waitForTimeout(8000);
  await syncAll(b, a, b, a);
  await expectCount(0, 2500, a, b);
  await restart(b);
  await syncAll(b, a);
  await expectCount(0, 2500, a, b);
  await end(clients);
});

test('6 a password change that breaks off', async ({ browser, baseURL, testRunId }) => {
  test.setTimeout(400000);
  const config = getSuperSyncConfig(await createTestUser(testRunId));
  const old = { ...config, isEncryptionEnabled: true, password: `old-${testRunId}` };
  const a = await createSimulatedClient(browser as never, baseURL!, 'A', testRunId);
  const clients: C[] = [a];
  const page = new ImportPage(a.page);
  await page.navigateToImportPage();
  await page.importBackupFile(bigBackup());
  await a.page.waitForTimeout(3000);
  await a.sync.setupSuperSync(old as never);
  await syncAll(a);
  await expectCount(0, 2500, a);
  await afterFirstPart(a, async () => true);
  await a.sync
    .changeEncryptionPassword(`new-${testRunId}`)
    .then(() => Promise.reject(new Error('It must not say that it worked')))
    .catch((e) => expect(String(e)).not.toContain('must not'));
  await a.page.keyboard.press('Escape');
  await a.page.keyboard.press('Escape');
  await a.page.unroute(/\/api\/field-sync/);
  await restart(a);
  // As if nothing had happened: everybody goes on with the old password.
  await a.workView.addTask(`After-${testRunId}`);
  await syncAll(a);
  const c = await createSimulatedClient(browser as never, baseURL!, 'C', testRunId);
  clients.push(c);
  await c.sync.setupSuperSync(old as never);
  await expectCount(0, 2500, a, c);
  await waitForTask(c.page, `After-${testRunId}`);
  await end(clients);
});

test('9 work in the first tab while a second one is open', async ({
  browser,
  baseURL,
  testRunId,
}) => {
  test.setTimeout(240000);
  const { clients } = await setUp({ browser: browser as never, baseURL }, testRunId, [
    'A',
    'B',
  ]);
  const [a, b] = clients;
  const t = (n: string): string => `${n}-${testRunId}`;
  await a.workView.addTask(t('Other'));
  await syncAll(a, b);
  const second = await a.context.newPage();
  await second.goto('/');
  await expect(second.getByText('App is already open')).toBeVisible();
  // Before, the engine behind that page went on, with a sync of its own.
  await b.workView.addTask(t('New'));
  await syncAll(b, a);
  await second.waitForTimeout(3000);
  await a.context.setOffline(true);
  await a.workView.addTask(t('Afterwards'));
  await a.page.waitForTimeout(500);
  await a.page.close();
  await a.context.setOffline(false);
  await second.reload();
  await waitForAppReady(second);
  await expectSeen([{ ...a, page: second } as C], ['Other', 'New', 'Afterwards']);
  await end(clients);
});

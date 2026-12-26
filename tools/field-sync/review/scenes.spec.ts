import { readFileSync, writeFileSync } from 'node:fs';
import { test } from '../fixtures/supersync.fixture';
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
import { DIALOG } from '../utils/audit-import-encryption-helpers';

/*
 * Findings 1 to 7 of docs/plans/2026-12-26-field-sync-trial-review.md in the running app.
 * It prints what every device shows and asserts nothing. To run it on the trial's branch,
 * with the trial's server and web build running:
 *   cp tools/field-sync/review/scenes.spec.ts e2e/field-sync/
 *   npm run field-sync:e2e scenes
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
const seen = async (when: string, ...clients: C[]): Promise<void> => {
  for (const c of clients)
    console.log(
      `## ${when} | ${c.clientName}: ${await js<string>(c, SEEN).catch((e) => 'NO ANSWER ' + String(e).split('\n')[0].slice(0, 160))}`,
    );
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
  for (const c of clients)
    await c.sync
      .syncAndWait()
      .catch((e) =>
        console.log(`## ${c.clientName} SYNC: ${String(e).split('\n')[0].slice(0, 200)}`),
      );
};
const restart = async (c: C): Promise<void> => {
  await c.page.reload();
  await waitForAppReady(c.page).catch((e) =>
    console.log(
      `## ${c.clientName} DOES NOT START: ${String(e).split('\n')[0].slice(0, 200)}`,
    ),
  );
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
    c.page.on('pageerror', (e) =>
      console.log(`## ${name} ERROR ${String(e).slice(0, 120)}`),
    );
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
  await seen('archived', a, b);
  await restore(a, t('Parent'));
  await syncAll(a, b);
  await seen('restored', a, b);
  await b.page.waitForTimeout(6000);
  await restart(b);
  await seen('B started again', b);
  await navigateToWorkView(a);
  await a.workView.addTask(t('New'));
  await syncAll(a, b);
  await seen('after a new task from A', a, b);
  await restart(b);
  await seen('B started once more', b);
  const c = await join('C');
  await syncAll(c);
  await seen('a new device', c);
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
  await seen('offline', a, b);
  for (const c of [a, b]) await c.context.setOffline(false);
  await syncAll(a, b, a);
  await seen('synced', a, b);
  await a.workView.addTask(t('Afterwards')).catch(() => console.log('## A cannot add'));
  await syncAll(a, b);
  await seen('A wrote one more', a, b);
  await a.page.waitForTimeout(6000);
  await restart(a);
  await restart(b);
  await seen('both started again', a, b);
  const c = await join('C').catch(
    (e) => (console.log('## C ' + String(e).split('\n')[0].slice(0, 200)), undefined),
  );
  await seen('a new device', ...(c ? [c] : clients.slice(2)));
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
  await seen('after the sync', a, b);
  const archiveInInbox = async (c: C, title: string): Promise<void> => {
    await c.workView.gotoInbox();
    await markTaskDoneByKey(c, title);
    const archive = c.page.locator('.e2e-move-done-to-archive').first();
    await archive.click();
    await c.page.waitForTimeout(1200);
  };
  await archiveInInbox(b, t('Tickets'));
  await seen('B archived Tickets', b);
  await syncAll(b, a, b);
  await seen('synced', a, b);
  await navigateToWorkView(a);
  await a.workView.addTask(t('New'));
  await syncAll(a, b);
  await seen('after a new task from A', a, b);
  await archiveInInbox(a, t('Tickets')).catch((e) =>
    console.log('## cannot archive again ' + String(e).split('\n')[0].slice(0, 120)),
  );
  await syncAll(a, b, a);
  await seen('A archived it again', a, b);
  const c = await join('C');
  await syncAll(c);
  await seen('a new device', c);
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
  console.log('## check()', await js(a, 'fieldSync.check()'));
  await restore(a, t('Parent'));
  await a.workView
    .addTask(t('Written later'))
    .catch((e) => console.log('## cannot add ' + String(e).slice(0, 100)));
  await a.page.waitForTimeout(6000);
  await a.page.reload();
  await waitForAppReady(a.page).catch(() => console.log('## does not start'));
  await seen('started again', a);
  await end(clients);
});

test('7 the start of an avoid habit', async ({ browser, baseURL, testRunId }) => {
  test.setTimeout(240000);
  const { clients } = await setUp({ browser: browser as never, baseURL }, testRunId, [
    'A',
    'B',
  ]);
  const [a, b] = clients;
  const day = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);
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
  const show = async (when: string): Promise<void> => {
    for (const c of [a, b])
      console.log(
        `## ${when} | ${c.clientName}: ` +
          (await js<string>(
            c,
            `(() => { let r; __e2eTestHelpers.store.subscribe((s) => { r = JSON.stringify(s.simpleCounter.entities[${JSON.stringify(id)}]?.countOnDay); }).unsubscribe(); return r; })()`,
          )),
      );
  };
  await show('added on A');
  await syncAll(a, b);
  await show('synced');
  await b.workView.addTask(`Something-${testRunId}`);
  await syncAll(b, a);
  await show('after a new task from B');
  await end(clients);
});

/** Runs once, before the request that follows the one which began a new life of the account. */
const afterFirstBatch = async (c: C, fn: () => Promise<boolean>): Promise<void> => {
  let life = '';
  let isNext = false;
  let isOver = false;
  await c.page.route(/\/api\/field-sync/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (isNext && !isOver) {
      isOver = !(await fn());
      if (!isOver) return route.abort();
    }
    const response = await route.fetch();
    const body = (await response.json()) as {
      life: string;
      landed: number[] | null;
      isFromStart: boolean;
    };
    console.log(
      `## ${c.clientName} request: landed ${body.landed?.length ?? 'none'}, life ${body.life.slice(0, 4)}, from start ${body.isFromStart}`,
    );
    if (life && body.life !== life && (body.landed?.length ?? 0) > 0) isNext = true;
    life = body.life;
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
    const { dueDay, ...base } = task.entities['active-task-2'];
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
const COUNT = `(() => { let r; __e2eTestHelpers.store.subscribe((s) => { const t = Object.values(s.tasks.entities); r = t.length + ' tasks, thrown away: ' + t.filter((x) => /Unwanted/.test(x.title)).length + ', big: ' + t.filter((x) => /^Big /.test(x.title)).length; }).unsubscribe(); return r; })()`;
const counted = async (when: string, ...clients: C[]): Promise<void> => {
  for (const c of clients)
    console.log(
      `## ${when} | ${c.clientName}: ${await js<string>(c, COUNT).catch((e) => String(e).slice(0, 120))}`,
    );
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
  await counted('before', a, b);
  // B syncs while A is still sending: its own timer, a push or a change would do the same.
  await afterFirstBatch(a, async () => {
    await syncAll(b);
    await counted('B synced after the first batch', b);
    return false;
  });
  await a.sync.setupSuperSync({ ...config, waitForInitialSync: false });
  await a.sync.chooseSyncImportUseLocal({ timeout: 60000 });
  await a.page.waitForTimeout(25000);
  await counted('A replaced the account, B was open', a, b);
  await syncAll(b, a, b, a);
  await counted('after more syncs', a, b);
  await restart(b);
  await syncAll(b, a);
  await counted('after a restart of B', a, b);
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
  await counted('A has the big account', a);
  await afterFirstBatch(a, async () => {
    console.log('## the connection breaks after the first batch');
    return true;
  });
  await a.sync
    .changeEncryptionPassword(`new-${testRunId}`)
    .catch((e) => console.log('## A: ' + String(e).split('\n')[0].slice(0, 200)));
  const texts = await a.page
    .locator('snack-custom, mat-dialog-container, simple-snack-bar')
    .allInnerTexts();
  console.log('## A says: ' + texts.join(' / ').replace(/\s+/g, ' ').slice(0, 400));
  await a.page.keyboard.press('Escape');
  await a.page.keyboard.press('Escape');
  await a.page.unroute(/\/api\/field-sync/);
  await a.page.reload();
  await waitForAppReady(a.page);
  await syncAll(a);
  await counted('A synced again', a);
  for (const password of [old.password, `new-${testRunId}`]) {
    const c = await createSimulatedClient(
      browser as never,
      baseURL!,
      password.slice(0, 3),
      testRunId,
    );
    clients.push(c);
    await c.sync
      .setupSuperSync({
        ...config,
        isEncryptionEnabled: true,
        password,
        waitForInitialSync: false,
      } as never)
      .catch((e) =>
        console.log(
          '## ' + password.slice(0, 3) + ': ' + String(e).split('\n')[0].slice(0, 160),
        ),
      );
    await c.page.waitForTimeout(8000);
    const isAsked = await c.page
      .locator(DIALOG.decryptError)
      .isVisible()
      .catch(() => false);
    console.log(
      `## a new device with the ${password.slice(0, 3)} password: asked for the password again: ${isAsked}`,
    );
    await counted('new device, ' + password.slice(0, 3) + ' password', c);
  }
  await end(clients);
});

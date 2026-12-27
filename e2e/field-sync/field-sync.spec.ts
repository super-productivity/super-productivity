import { expect, test } from '../fixtures/supersync.fixture';
import {
  archiveDoneTasks,
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  getTaskElement,
  markTaskDone,
  type SimulatedE2EClient,
  startTimeTracking,
  stopTimeTracking,
  SUPERSYNC_BASE_URL,
  waitForTask,
} from '../utils/supersync-helpers';
import { getArchiveYoungTasks } from '../utils/audit-archive-helpers';
import {
  crossDayWithControlSeries,
  getRepeatSeriesView,
  openRecurDialog,
  saveRecurDialog,
} from '../utils/recurring-task-helpers';
import { fillMarkdownEditor, openNotesEditor } from '../utils/markdown-editor';
import { waitForAppReady } from '../utils/waits';
import { TaskPage } from '../pages/task.page';

interface Diary {
  device: string;
  entries: unknown[];
  state: unknown;
}
interface Engine {
  diary: {
    start(): Promise<void>;
    read(): Promise<Diary>;
    replay(diaries: Diary[]): Promise<Record<string, string[]>>;
  };
  defect: { is?: string };
  check(): Promise<string[]>;
  flush(): Promise<void>;
}
const openRecurDialogOf = async (
  { page }: SimulatedE2EClient,
  title: string,
): Promise<void> => {
  await new TaskPage(page).openTaskDetail(
    page.locator(`task:has-text("${title}")`).first(),
  );
  await openRecurDialog(page);
};

const markOpenCopyDone = async (
  { page }: SimulatedE2EClient,
  title: string,
): Promise<void> =>
  new TaskPage(page).markTaskAsDone(
    page.locator(`task:not(.isDone):has-text("${title}")`).first(),
  );

const blockBackgroundSync = (): void => {
  for (const key of ['AUTO_SYNC', 'WS_DOWNLOAD', 'IMMEDIATE_UPLOAD'])
    Object.assign(globalThis, { [`__SP_E2E_BLOCK_${key}`]: true });
};

/** `… : <shown> | <expected>`, where only "done at" differs. */
const isSameButForTime = (line: string): boolean => {
  const [shown, expected] = line
    .slice(line.indexOf('): ') + 3)
    .replace(/"doneOn":\d+/g, '')
    .split(' | ');
  return shown === expected;
};
const engineOf = 'fieldSync' as keyof Window;

/** What the screen shows has to be what the rows say, on every device. */
const expectRowsToAgree = async (client: SimulatedE2EClient): Promise<void> =>
  expect(
    await client.page.evaluate(
      (name) => (window[name] as unknown as Engine).check(),
      engineOf,
    ),
    `${client.clientName}: the screen and the rows`,
  ).toEqual([]);

const trackFor = async (
  client: SimulatedE2EClient,
  title: string,
  ms: number,
): Promise<void> => {
  await startTimeTracking(client, title);
  await client.page.waitForTimeout(ms);
  await stopTimeTracking(client, title);
};

/** Tracked time and notes as they are in the store; the screen rounds to minutes. */
const readTask = (
  client: SimulatedE2EClient,
  title: string,
): Promise<{ timeSpent: number; notes?: string; isDone: boolean; projectId: string }> =>
  client.page.evaluate((name) => {
    type Task = {
      title: string;
      timeSpent: number;
      notes?: string;
      isDone: boolean;
      projectId: string;
    };
    const helpers = (
      window as unknown as {
        __e2eTestHelpers: { store: { subscribe(fn: (s: unknown) => void): object } };
      }
    ).__e2eTestHelpers;
    let root: { tasks: { entities: Record<string, Task> } } | undefined;
    helpers.store.subscribe((state) => (root = state as typeof root));
    const task = Object.values(root!.tasks.entities).find((t) => t.title.includes(name))!;
    const { timeSpent, notes, isDone, projectId } = task;
    return { timeSpent, notes, isDone, projectId };
  }, title);

const addNote = async (
  client: SimulatedE2EClient,
  title: string,
  text: string,
): Promise<void> => {
  const { page } = client;
  await new TaskPage(page).openTaskDetail(getTaskElement(client, title).first());
  const notes = await openNotesEditor(page.locator('task-detail-panel'));
  await fillMarkdownEditor(notes, text);
  await page.keyboard.press('Escape');
  await expect
    .poll(async () => (await readTask(client, title)).notes ?? '')
    .toContain(text);
};

test.describe('field sync', () => {
  const story = async (
    { browser, baseURL }: { browser: never; baseURL?: string },
    testRunId: string,
    defect?: string,
  ): Promise<void> => {
    const user = await createTestUser(testRunId);
    const config = getSuperSyncConfig(user);
    const clients: SimulatedE2EClient[] = [];
    const join = async (name: string): Promise<SimulatedE2EClient> => {
      const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
      clients.push(client);
      await client.sync.setupSuperSync(config);
      return client;
    };
    try {
      const a = await join('A');
      const title = `Report-${testRunId}`;
      await a.workView.addTask(title);
      await a.sync.syncAndWait();
      const b = await join('B');
      await b.sync.syncAndWait();
      await waitForTask(b.page, title);

      // B goes offline: a note, tracked time and "done". Then the app is closed and opened.
      await b.context.setOffline(true);
      await addNote(b, title, 'Written on the train');
      await trackFor(b, title, 3500);
      await markTaskDone(b, title);
      await b.page.evaluate(
        (key) => (window[key] as unknown as Engine).flush(),
        engineOf,
      );

      // A has not seen any of it, and changes the title.
      const newTitle = `Yearly-${testRunId}`;
      await new TaskPage(a.page).editTaskTitle(
        getTaskElement(a, title).first(),
        newTitle,
      );
      await a.sync.syncAndWait();

      // The app's files come from a server too, so it is reloaded with the network back,
      // but before any sync.
      await b.page.route(/\/api\/field-sync/, (route) => route.abort());
      await b.context.setOffline(false);
      await b.page.reload();
      await waitForAppReady(b.page);
      for (const { page } of defect ? [a, b] : [])
        await page.evaluate(
          ([key, is]) => ((window[key as never] as unknown as Engine).defect.is = is),
          [engineOf, defect] as const,
        );
      expect(await readTask(b, title)).toMatchObject({
        notes: expect.stringContaining('Written on the train'),
        isDone: true,
      });
      const { timeSpent } = await readTask(b, title);
      expect(timeSpent).toBeGreaterThanOrEqual(2000);
      await b.page.unroute(/\/api\/field-sync/);

      await b.sync.syncAndWait();
      await a.sync.syncAndWait();
      const c = await join('C');
      await c.sync.syncAndWait();
      for (const client of [a, b, c]) {
        await expect
          .poll(() => readTask(client, newTitle).catch(() => undefined), {
            message: `${client.clientName} shows all changes`,
            timeout: 10_000,
          })
          .toMatchObject({
            notes: expect.stringContaining('Written on the train'),
            isDone: true,
            timeSpent,
          });
        await expectRowsToAgree(client);
      }
    } finally {
      for (const client of clients) await closeClient(client);
    }
  };

  test('keeps what two devices changed on one task without having seen each other', async ({
    browser,
    baseURL,
    testRunId,
  }) => story({ browser: browser as never, baseURL }, testRunId));

  // A clean run proves little until a planted fault shows that this test can fail: here the
  // newer row wins as a whole, as if there were one stamp per entry.
  test('notices when whole rows win instead of fields', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    await expect(
      story({ browser: browser as never, baseURL }, testRunId, 'wholeRow'),
    ).rejects.toThrow(/shows all changes/);
  });

  // Found by the scripted days in the running app: the seconds since the last save were gone
  // as soon as something arrived from another device.
  test('keeps the time that is being tracked while news arrive', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const config = getSuperSyncConfig(await createTestUser(testRunId));
    const clients: SimulatedE2EClient[] = [];
    try {
      for (const name of ['A', 'B']) {
        clients.push(await createSimulatedClient(browser, baseURL!, name, testRunId));
        await clients[clients.length - 1].sync.setupSuperSync(config);
      }
      const [a, b] = clients;
      const title = `Tracked-${testRunId}`;
      await a.workView.addTask(title);
      await a.sync.syncAndWait();
      await b.sync.syncAndWait();
      await waitForTask(b.page, title);
      await b.workView.addTask(`News-${testRunId}`);
      await b.sync.syncAndWait();

      await startTimeTracking(a, title);
      await expect
        .poll(async () => (await readTask(a, title)).timeSpent, { timeout: 15_000 })
        .toBeGreaterThan(3000);
      const { timeSpent } = await readTask(a, title);
      await a.sync.triggerSync();
      await waitForTask(a.page, `News-${testRunId}`);
      expect((await readTask(a, title)).timeSpent).toBeGreaterThanOrEqual(timeSpent);
      await stopTimeTracking(a, title);
      await expectRowsToAgree(a);
    } finally {
      for (const client of clients) await closeClient(client);
    }
  });

  // The same copies of repeating tasks come up on both devices, and one archives them
  // together before the other has ever synced its own.
  test('archives repeating tasks that both devices created by themselves', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240_000);
    const config = getSuperSyncConfig(await createTestUser(testRunId));
    const clients: SimulatedE2EClient[] = [];
    try {
      for (const name of ['Desktop', 'Phone'])
        clients.push(
          await createSimulatedClient(browser, baseURL!, name, testRunId, {
            seedBeforeBoot: (page) =>
              page.clock.setSystemTime(new Date('2026-06-15T15:00:00')),
          }),
        );
      const [desktop, phone] = clients;
      await desktop.sync.setupSuperSync(config);
      const titles = ['Water', 'Stretch'].map((t) => `${t}-${testRunId}`);
      for (const title of titles) {
        await desktop.workView.addTask(title);
        await openRecurDialogOf(desktop, title);
        await saveRecurDialog(desktop.page);
        await desktop.page.keyboard.press('Escape');
        await markTaskDone(desktop, title);
      }
      await desktop.sync.syncAndWait();
      await phone.sync.setupSuperSync(config);
      await phone.sync.syncAndWait();
      await phone.page.evaluate(blockBackgroundSync);

      for (const { page } of clients)
        for (const title of titles)
          await crossDayWithControlSeries(page, title, '2026-06-16T09:00:00');
      const idsOf = async ({ page }: SimulatedE2EClient): Promise<string[]> =>
        (await Promise.all(titles.map((t) => getRepeatSeriesView(page, t))))
          .flatMap(({ tasks }) => tasks.filter(({ isDone }) => !isDone))
          .map(({ id }) => id)
          .sort();
      const copies = await idsOf(desktop);
      expect(copies.length).toBe(2);
      expect(await idsOf(phone)).toEqual(copies);

      for (const title of titles) await markOpenCopyDone(desktop, title);
      await archiveDoneTasks(desktop);
      await desktop.sync.syncAndWait();
      for (const client of [phone, desktop, phone]) await client.sync.syncAndWait();
      for (const client of clients) {
        const archived = (await getArchiveYoungTasks(client.page)) ?? [];
        const ids = archived.map(({ id }) => id);
        expect(ids, client.clientName).toEqual(expect.arrayContaining(copies));
        expect(await idsOf(client), client.clientName).toEqual([]);
        await expectRowsToAgree(client);
      }
    } finally {
      for (const client of clients) await closeClient(client);
    }
  });

  test('the diaries of two devices say what should have come out', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const config = getSuperSyncConfig(await createTestUser(testRunId));
    const clients: SimulatedE2EClient[] = [];
    const startDiary = ({ page }: SimulatedE2EClient): Promise<void> =>
      page.evaluate((key) => (window[key] as unknown as Engine).diary.start(), engineOf);
    try {
      for (const name of ['A', 'B', 'Judge'])
        clients.push(await createSimulatedClient(browser, baseURL!, name, testRunId));
      const [a, b, judge] = clients;
      await startDiary(a);
      await a.sync.setupSuperSync(config);
      await b.sync.setupSuperSync(config);
      await startDiary(b);
      const title = `Diary-${testRunId}`;
      await a.workView.addTask(title);
      await a.sync.syncAndWait();
      await b.sync.syncAndWait();
      await waitForTask(b.page, title);
      await trackFor(b, title, 3000);
      await addNote(a, title, 'From the diary');
      await b.workView.addTask(`Second-${testRunId}`);
      await markTaskDone(b, title);
      for (const client of [b, a, b]) await client.sync.syncAndWait();

      const replay = async (isWrong: boolean): Promise<string[]> => {
        const diaries: Diary[] = [];
        for (const { page } of [a, b])
          diaries.push(
            await page.evaluate(
              (key) => (window[key] as unknown as Engine).diary.read(),
              engineOf,
            ),
          );
        // A device that shows something else than what was done has to be noticed.
        if (isWrong)
          diaries[1] = JSON.parse(
            JSON.stringify(diaries[1]).replaceAll('From the diary', 'Something else'),
          ) as Diary;
        const found = await judge.page.evaluate(
          ([key, all]) =>
            (window[key as never] as unknown as Engine).diary.replay(all as Diary[]),
          [engineOf, diaries] as const,
        );
        // Settings such as the server are different on purpose, and every device made its
        // own tag for today.
        return Object.values(found)
          .flat()
          .filter(
            (line) =>
              /^(task|note|project|tag)\b/.test(line) &&
              !line.startsWith('tag.created') &&
              // Done a moment earlier or later is the same.
              !isSameButForTime(line),
          );
      };
      expect(await replay(false)).toEqual([]);
      expect((await replay(true)).join('\n')).toContain('Something else');
    } finally {
      for (const client of clients) await closeClient(client);
    }
  });

  test('sends nothing that can be read', async ({ browser, baseURL, testRunId }) => {
    const user = await createTestUser(testRunId);
    const client = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
    try {
      const bodies: string[] = [];
      client.page.on('response', async (response) => {
        if (response.url().startsWith(SUPERSYNC_BASE_URL))
          bodies.push(await response.text().catch(() => ''));
      });
      await client.sync.setupSuperSync(getSuperSyncConfig(user));
      const secret = `Secret${testRunId}`;
      await client.workView.addTask(secret);
      await client.sync.syncAndWait();
      const headers = new Headers({
        authorization: `Bearer ${user.token}`,
        // eslint-disable-next-line @typescript-eslint/naming-convention
        'content-type': 'application/json',
      });
      const stored = await fetch(`${SUPERSYNC_BASE_URL}/api/field-sync`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientId: 'spy', since: 0, rows: [] }),
      });
      const { news } = (await stored.json()) as { news: [string, number, string][] };
      expect(news.some(([id]) => id.startsWith('task:'))).toBe(true);
      const readable = news.map(([id, , blob]) => id + atob(blob)).join('\n');
      expect(readable).not.toContain(secret);
      expect(bodies.join('\n')).not.toContain(secret);
    } finally {
      await closeClient(client);
    }
  });
});

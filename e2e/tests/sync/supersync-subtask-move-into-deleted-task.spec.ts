import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import { allowDevErrorsInCurrentTest } from '../../utils/runtime-errors';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { startTaskDrag } from '../../utils/task-multi-drag';
import { waitForAppReady } from '../../utils/waits';

/**
 * One device drags a subtask into a task that another device deletes before
 * either syncs. The move declares only the subtask and the delete only the
 * task, so conflict detection never sees the two together. The subtask was not
 * in the deleted task when the user deleted it, so it must survive, and every
 * device, also one that joins later, must end with the same tasks.
 */

/** Each task of the test by its short name, with both sides of the parent link. */
type Tree = Record<string, { parent: string | null; subTasks: string[] }>;

const treeOf = ({ page }: SimulatedE2EClient, runId: string): Promise<Tree> =>
  page.evaluate((suffix) => {
    type Task = { title: string; parentId?: string | null; subTaskIds: string[] };
    type State = { tasks: { ids: string[]; entities: Record<string, Task> } };
    let state!: State;
    (
      window as unknown as {
        __e2eTestHelpers: {
          store: { subscribe: (fn: (s: State) => void) => { unsubscribe: () => void } };
        };
      }
    ).__e2eTestHelpers.store
      .subscribe((s) => (state = s))
      .unsubscribe();
    const { ids, entities } = state.tasks;
    // Titles end in `<name>-<runId>`; an id that resolves to no task stays visible.
    const nameOf = (id: string): string =>
      entities[id]?.title.slice(0, -suffix.length).split('-').pop() ?? `missing:${id}`;
    return Object.fromEntries(
      ids
        .filter((id) => entities[id].title.endsWith(suffix))
        .map((id) => [
          nameOf(id),
          {
            parent: entities[id].parentId ? nameOf(entities[id].parentId!) : null,
            subTasks: entities[id].subTaskIds.map(nameOf),
          },
        ]),
    );
  }, `-${runId}`);

const pendingCount = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('SUP_OPS');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      const all = await new Promise<
        { source: string; syncedAt?: number; rejectedAt?: number }[]
      >((resolve, reject) => {
        const r = db.transaction('ops').objectStore('ops').getAll();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      return all.filter((e) => e.source === 'local' && !e.syncedAt && !e.rejectedAt)
        .length;
    } finally {
      db.close();
    }
  });

// A real successful download, then neither an error nor a dataset choice.
const sync = async (client: SimulatedE2EClient): Promise<void> => {
  const downloaded = client.page.waitForResponse(
    (r) => r.url().includes('/api/sync/ops') && r.request().method() === 'GET',
  );
  await client.sync.clickSyncBtn();
  expect((await downloaded).ok()).toBe(true);
  await expect
    .poll(
      async () =>
        (await client.sync.conflictDialog.isVisible())
          ? 'conflict-dialog'
          : (await client.sync.hasSyncError())
            ? 'error'
            : !(await client.sync.syncSpinner.isVisible()) &&
                (await client.sync.syncConfirmedIcon.isVisible())
              ? 'in-sync'
              : 'pending',
      { timeout: 30000 },
    )
    .toBe('in-sync');
};

const setBlockFlags = (): void => {
  const flags = globalThis as typeof globalThis & Record<string, boolean>;
  flags['__SP_E2E_BLOCK_AUTO_SYNC'] = true;
  flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = true;
  flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = true;
};

/** The row whose own title ends in `title`; `has-text` would match its parent too. */
const rowOf = ({ page }: SimulatedE2EClient, title: string): Locator =>
  page
    .locator('task-title:not(task-detail-panel *)')
    .filter({ hasText: new RegExp(`(^|[\\s-])${title}\\s*$`) })
    .locator('xpath=ancestor::task[1]')
    .and(page.locator('task:not(.ng-animating)'));

const addFamily = async (
  client: SimulatedE2EClient,
  root: string,
  subTask: string,
): Promise<void> => {
  await client.workView.addTask(root);
  await client.workView.addSubTask(rowOf(client, root), subTask);
};

const dragRowInto = async (
  client: SimulatedE2EClient,
  source: string,
  newParent: string,
): Promise<void> => {
  const { page } = client;
  const list = rowOf(client, newParent).locator('task-list').first();
  await list.scrollIntoViewIfNeeded();
  await startTaskDrag(page, rowOf(client, source).locator('done-toggle').first());
  // Lists shift while the row passes over them: aim again until it is inside.
  await expect(async () => {
    const box = await list.locator('task').first().boundingBox();
    if (!box) throw new Error('Missing drop target');
    const halfWidth = box.width / 2;
    const halfHeight = box.height / 2;
    await page.mouse.move(box.x + halfWidth, box.y + halfHeight, { steps: 10 });
    await expect(list.locator('.cdk-drag-placeholder')).toHaveCount(1, { timeout: 500 });
  }).toPass({ timeout: 15000 });
  await page.mouse.up();
  // Until the drop animation ends, the dragged row exists up to three times.
  await expect(page.locator('.cdk-drag-preview, .cdk-drag-placeholder')).toHaveCount(0);
  await expect(list.locator('task').filter({ hasText: source })).toHaveCount(1);
};

const deleteRow = async (client: SimulatedE2EClient, title: string): Promise<void> => {
  const row = rowOf(client, title);
  await row.focus();
  await row.press('Backspace');
  // The app asks first by default. Don't accept any snack as the answer: an
  // "Already in sync" snack from the last sync can still be showing.
  await client.page.locator('mat-dialog-actions button', { hasText: 'Delete' }).click();
  await expect(row).toHaveCount(0);
};

for (const first of ['mover', 'deleter'] as const) {
  test(`@supersync subtask moved into a concurrently deleted task survives / ${first} syncs first`, async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    // A new device replays the move before the delete, whose reducer reports the
    // subtask the delete did not name. The rows after it bring the subtask back.
    allowDevErrorsInCurrentTest(/\[deleteTaskHelper\] Found 1 orphan subtask/);
    const clients: SimulatedE2EClient[] = [];
    try {
      const config = getSuperSyncConfig(await createTestUser(testRunId));
      const makeClient = async (name: string): Promise<SimulatedE2EClient> => {
        const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
        clients.push(client);
        await client.sync.setupSuperSync(config);
        // Only explicit syncs run, also after a reload.
        await client.page.addInitScript(setBlockFlags);
        await client.page.evaluate(setBlockFlags);
        return client;
      };
      const [r1, s1, q1, y1] = ['R1', 'S1', 'Q1', 'Y1'].map((n) => `${n}-${testRunId}`);

      const mover = await makeClient('Mover');
      await addFamily(mover, r1, s1);
      await addFamily(mover, q1, y1);
      await sync(mover);
      const deleter = await makeClient('Deleter');
      await sync(deleter);
      const seeded: Tree = {
        R1: { parent: null, subTasks: ['S1'] },
        S1: { parent: 'R1', subTasks: [] },
        Q1: { parent: null, subTasks: ['Y1'] },
        Y1: { parent: 'Q1', subTasks: [] },
      };
      expect(await treeOf(mover, testRunId)).toEqual(seeded);
      expect(await treeOf(deleter, testRunId)).toEqual(seeded);

      // The crossing: both changes are made before either device syncs.
      await dragRowInto(mover, s1, q1);
      await expect.poll(() => pendingCount(mover.page)).toBe(1);
      expect((await treeOf(mover, testRunId)).S1.parent).toBe('Q1');
      await deleteRow(deleter, q1);
      await expect.poll(() => pendingCount(deleter.page)).toBe(1);

      const order = first === 'mover' ? [mover, deleter] : [deleter, mover];
      for (const client of [...order, ...order]) await sync(client);

      const read = async (): Promise<Record<string, Tree>> => ({
        mover: await treeOf(mover, testRunId),
        deleter: await treeOf(deleter, testRunId),
      });
      const synced = await read();
      for (const client of order) {
        await client.page.reload();
        await waitForAppReady(client.page);
        await sync(client);
      }
      const reloaded = await read();
      const fresh = await makeClient('Fresh');
      await sync(fresh);

      // Compared in one go, so that a failure shows every device.
      const expected: Tree = {
        R1: { parent: null, subTasks: ['S1'] },
        S1: { parent: 'R1', subTasks: [] },
      };
      expect({ synced, reloaded, fresh: await treeOf(fresh, testRunId) }).toEqual({
        synced: { mover: expected, deleter: expected },
        reloaded: { mover: expected, deleter: expected },
        fresh: expected,
      });
    } finally {
      for (const client of clients) await closeClient(client);
    }
  });
}

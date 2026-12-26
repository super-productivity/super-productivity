import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import {
  createView,
  fillViewEditor,
  openViewEditor,
  readBoard,
  saveViewEditor,
  sideNavViewRow,
} from '../../utils/view-helpers';
import { waitForAppReady, waitForMenuSettled } from '../../utils/waits';

/**
 * #12899: A deletes a view, B renames it afterwards, and neither has synced. The
 * newer rename wins, so A has to bring the view back. A's delete carried only the
 * id, so A ended up with a view without a name and columns, and the validation
 * after each later sync failed. All devices must end with the renamed view.
 */

const setBlockFlags = (): void => {
  const flags = globalThis as typeof globalThis & Record<string, boolean>;
  flags['__SP_E2E_BLOCK_AUTO_SYNC'] = true;
  flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = true;
  flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = true;
};

/** Only explicit syncs run, so the changes cross in the order the test sets. */
const blockBackgroundSync = async (client: SimulatedE2EClient): Promise<void> => {
  await client.page.addInitScript(setBlockFlags);
  await client.page.evaluate(setBlockFlags);
};

/**
 * Real download, then fail on a sync error or the whole-dataset dialog:
 * `syncAndWait()` would silently pick a side and hide a divergence.
 */
const sync = async (client: SimulatedE2EClient): Promise<void> => {
  const downloaded = client.page.waitForResponse(
    (r) => r.url().includes('/api/sync/ops') && r.request().method() === 'GET',
  );
  await client.sync.clickSyncBtn();
  expect((await downloaded).ok()).toBe(true);
  let outcome = 'pending';
  await expect
    .poll(
      async () => {
        outcome = (await client.sync.conflictDialog.isVisible())
          ? 'conflict-dialog'
          : (await client.sync.hasSyncError())
            ? 'error'
            : !(await client.sync.syncSpinner.isVisible()) &&
                (await client.sync.syncConfirmedIcon.isVisible())
              ? 'in-sync'
              : 'pending';
        return outcome;
      },
      { timeout: 30000 },
    )
    .not.toBe('pending');
  expect(outcome).toBe('in-sync');
};

/** Deletes the open view from the title bar's "More actions". */
const deleteOpenView = async (page: Page): Promise<void> => {
  await page
    .locator('page-title .page-title-actions')
    .getByRole('button', { name: 'More actions' })
    .click();
  await waitForMenuSettled(page);
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page
    .locator('dialog-confirm')
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
};

test.describe('@supersync view delete vs a later rename (#12899)', () => {
  for (const firstToSync of ['renaming', 'deleting'] as const) {
    test(`the renamed view comes back whole (${firstToSync} client syncs first)`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(240000);
      const appUrl = baseURL || 'http://localhost:4242';
      const newTitle = `Renamed-${testRunId}`;
      const clients: SimulatedE2EClient[] = [];
      const connect = async (name: string): Promise<SimulatedE2EClient> => {
        const client = await createSimulatedClient(browser, appUrl, name, testRunId);
        clients.push(client);
        await client.sync.setupSuperSync(config);
        return client;
      };
      const config = getSuperSyncConfig(await createTestUser(testRunId));
      try {
        const a = await connect('A');
        await createView(a.page, {
          title: `View-${testRunId}`,
          layout: 'board',
          sections: [
            { title: 'High', rules: [{ rule: 'Priority', value: 'High' }] },
            { title: 'Low', rules: [{ rule: 'Priority', value: 'Low' }] },
          ],
        });
        const viewId = a.page.url().match(/#\/boards\/([^/?]+)/)?.[1] ?? '';
        expect(viewId).not.toBe('');
        await a.sync.syncAndWait();

        const b = await connect('B');
        await b.sync.syncAndWait();
        await b.page.goto(`/#/boards/${viewId}`);
        for (const client of clients) await blockBackgroundSync(client);

        // A deletes, then B renames; neither has synced.
        await deleteOpenView(a.page);
        await expect.poll(() => readBoard(a.page, viewId)).toBeUndefined();
        const editor = await openViewEditor(b.page);
        await fillViewEditor(b.page, editor, { title: newTitle });
        await saveViewEditor(editor);
        await expect
          .poll(async () => (await readBoard(b.page, viewId))?.title)
          .toBe(newTitle);
        const expected = await readBoard(b.page, viewId);
        expect(expected?.panels).toHaveLength(2);

        const [first, second] = firstToSync === 'renaming' ? [b, a] : [a, b];
        await sync(first);
        await sync(second);
        await sync(first);
        await sync(second);

        const c = await connect('C');
        await sync(c);

        for (const client of clients) {
          expect(await readBoard(client.page, viewId)).toEqual(expected);
          await expect(sideNavViewRow(client.page, viewId)).toContainText(newTitle);
        }
        await a.page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAppReady(a.page, { ensureRoute: false });
        await expect.poll(() => readBoard(a.page, viewId)).toEqual(expected);
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});

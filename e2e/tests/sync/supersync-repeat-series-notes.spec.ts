import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import {
  getRepeatNotes,
  openRecurDialog,
  saveRecurDialog,
  setRecurDefaultNotes,
} from '../../utils/recurring-task-helpers';
import { fillMarkdownEditor, openNotesEditor } from '../../utils/markdown-editor';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import { TaskPage } from '../../pages/task.page';

/**
 * "Update all instances" gives new default notes to the open copies that still
 * have the old ones, each as an update of its own. Device B edits the notes of
 * such a copy before it has seen the new default: the series and the copy are
 * separate entities, so the default always arrives, and the copy's notes are one
 * last-write-wins value on every device.
 */

const START = '2026-06-15T09:00:00';
const EARLIER = '2026-06-15T10:00:00';
const LATER = '2026-06-15T18:00:00';

const openCopy = async (client: SimulatedE2EClient, title: string): Promise<void> => {
  await new TaskPage(client.page).openTaskDetail(
    client.page.locator(`task:has-text("${title}")`).first(),
  );
};

test.describe('@supersync New default notes of a series against an edited copy', () => {
  // Both timestamp winners, each resolved by the winner and by the other device.
  for (const { later, resolver } of [
    { later: 'B', resolver: 'A' },
    { later: 'B', resolver: 'B' },
    { later: 'A', resolver: 'A' },
    { later: 'A', resolver: 'B' },
  ] as const) {
    test(`${later} writes later, ${resolver} resolves`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      const clients: SimulatedE2EClient[] = [];
      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const title = `SeriesNotes-${later}${resolver}-${testRunId}`;
        for (const name of ['A', 'B']) {
          const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
          clients.push(client);
          await client.page.clock.setSystemTime(new Date(START));
          await client.page.reload();
          await client.workView.waitForTaskList();
          await client.sync.setupSuperSync(syncConfig);
        }
        const [a, b] = clients;

        await a.workView.addTask(title);
        await waitForTask(a.page, title);
        await openCopy(a, title);
        await openRecurDialog(a.page);
        await saveRecurDialog(a.page);
        await setRecurDefaultNotes(a.page, 'Default A', 'Update all instances');
        await expect
          .poll(() => getRepeatNotes(a.page, title))
          .toEqual({ series: 'Default A', copies: ['Default A'] });
        await a.sync.syncAndWait();
        await b.sync.syncAndWait();
        await expect
          .poll(() => getRepeatNotes(b.page, title))
          .toEqual({ series: 'Default A', copies: ['Default A'] });
        for (const client of clients) {
          await client.page.evaluate(blockBackgroundSync);
        }

        await a.page.clock.setSystemTime(new Date(later === 'A' ? LATER : EARLIER));
        await setRecurDefaultNotes(a.page, 'Default B', 'Update all instances');
        await expect
          .poll(() => getRepeatNotes(a.page, title))
          .toEqual({ series: 'Default B', copies: ['Default B'] });

        await b.page.clock.setSystemTime(new Date(later === 'B' ? LATER : EARLIER));
        await openCopy(b, title);
        const editor = await openNotesEditor(b.page.locator('task-detail-panel'));
        await fillMarkdownEditor(editor, 'Mine');
        await b.page.keyboard.press('Escape');
        await expect
          .poll(() => getRepeatNotes(b.page, title))
          .toEqual({ series: 'Default A', copies: ['Mine'] });

        // The second one to sync finds the other's edit and resolves.
        const order = resolver === 'A' ? [b, a] : [a, b];
        for (const client of [...order, ...order]) {
          await client.sync.syncAndWait();
        }
        for (const client of clients) {
          await expect
            .poll(() => getRepeatNotes(client.page, title), {
              message: `client ${client.clientName}`,
            })
            .toEqual({
              series: 'Default B',
              copies: [later === 'B' ? 'Mine' : 'Default B'],
            });
        }
      } finally {
        for (const client of clients) {
          await closeClient(client);
        }
      }
    });
  }
});

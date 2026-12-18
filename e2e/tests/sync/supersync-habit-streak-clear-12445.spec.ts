import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { getStoreCounterByTitle } from '../../utils/audit-concurrency-helpers';

/**
 * Issue #12445 — turning streak tracking off in a habit's settings sets
 * `streakMinValue`, `streakWeekDays` and `streakMode` to `undefined`.
 * JSON.stringify dropped those keys from the `updateSimpleCounter` sync op,
 * so remote devices kept the stale streak settings.
 *
 * This test proves the full two-client round trip through a real SuperSync
 * server:
 * 1. Client A creates a habit with streak tracking enabled; both clients sync
 *    and hold `isTrackStreaks: true` with defined streak settings.
 * 2. Client A turns off "Track streaks" in the habit settings dialog, saves,
 *    and syncs.
 * 3. Client B syncs and MUST have `isTrackStreaks: false` and `undefined` for
 *    `streakMinValue`, `streakWeekDays`, and `streakMode`.
 */

const createHabitWithStreaks = async (
  client: SimulatedE2EClient,
  title: string,
): Promise<void> => {
  await client.page.goto('/#/habits');
  await client.page.waitForURL(/habits/);
  await client.page.waitForTimeout(500);

  const addBtn = client.page.locator('.add-habit-btn');
  await addBtn.waitFor({ state: 'visible', timeout: 10000 });
  await addBtn.click();

  const dialog = client.page.locator('dialog-simple-counter-edit-settings');
  await dialog.waitFor({ state: 'visible', timeout: 10000 });

  const titleInput = dialog.locator('formly-form input').first();
  await titleInput.waitFor({ state: 'visible', timeout: 5000 });
  await titleInput.fill(title);

  const saveBtn = dialog.locator('button[type="submit"]');
  await saveBtn.click();

  await dialog.waitFor({ state: 'hidden', timeout: 10000 });
  await client.page.waitForTimeout(500);
};

const turnOffStreakTracking = async (
  client: SimulatedE2EClient,
  title: string,
): Promise<void> => {
  await client.page.goto('/#/habits');
  await client.page.waitForURL(/habits/);
  await client.page.waitForTimeout(500);

  const habitTitle = client.page
    .locator(`.habit-row:has-text("${title}") .habit-title`)
    .first();
  await habitTitle.waitFor({ state: 'visible', timeout: 10000 });
  await habitTitle.click();

  const dialog = client.page.locator('dialog-simple-counter-edit-settings');
  await dialog.waitFor({ state: 'visible', timeout: 10000 });

  const trackStreaksCheckbox = dialog.getByRole('checkbox', {
    name: /Track streaks/i,
  });
  await trackStreaksCheckbox.waitFor({ state: 'visible', timeout: 5000 });
  await expect(trackStreaksCheckbox).toBeChecked();
  await trackStreaksCheckbox.uncheck();
  await expect(trackStreaksCheckbox).not.toBeChecked();

  const saveBtn = dialog.locator('button[type="submit"]');
  await saveBtn.click();

  await dialog.waitFor({ state: 'hidden', timeout: 10000 });
  await client.page.waitForTimeout(500);
};

test.describe('@supersync Habit streak clear (#12445)', () => {
  test('turning off streak tracking on A clears streak settings on B', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const habitTitle = `StreakHabit-${testRunId}`;
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      const user = await createTestUser(testRunId);
      const syncConfig = getSuperSyncConfig(user);

      clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
      await clientA.sync.setupSuperSync(syncConfig);

      clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
      await clientB.sync.setupSuperSync(syncConfig);

      // 1. Client A creates a habit with streak tracking enabled; sync A -> B
      await createHabitWithStreaks(clientA, habitTitle);
      await clientA.sync.syncAndWait();
      await clientB.sync.syncAndWait();

      await expect
        .poll(async () => (await getStoreCounterByTitle(clientB!, habitTitle))?.id)
        .toBe((await getStoreCounterByTitle(clientA, habitTitle))?.id);

      const initialB = await getStoreCounterByTitle(clientB, habitTitle);
      expect(initialB?.isTrackStreaks).toBe(true);
      expect(initialB?.streakMinValue).toBeDefined();
      expect(initialB?.streakWeekDays).toBeDefined();
      expect(initialB?.streakMode).toBeDefined();

      // 2. Client A turns off streak tracking, saves, and syncs
      await turnOffStreakTracking(clientA, habitTitle);
      await clientA.sync.syncAndWait();

      // 3. Client B syncs and must have the streak settings cleared
      await clientB.sync.syncAndWait();

      await expect
        .poll(
          async () =>
            (await getStoreCounterByTitle(clientB!, habitTitle))?.isTrackStreaks,
        )
        .toBe(false);

      const updatedB = await getStoreCounterByTitle(clientB, habitTitle);
      expect(updatedB?.streakMinValue).toBeUndefined();
      expect(updatedB?.streakWeekDays).toBeUndefined();
      expect(updatedB?.streakMode).toBeUndefined();
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });
});

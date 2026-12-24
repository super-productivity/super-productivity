import { test, expect } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

const setAlarmStyleReminderConfig = async (
  page: SimulatedE2EClient['page'],
  enabled: boolean,
): Promise<void> => {
  await page.evaluate((isEnabled) => {
    type StoreLike = { dispatch: (action: unknown) => void };
    const store = (window as unknown as { __e2eTestHelpers: { store: StoreLike } })
      .__e2eTestHelpers.store;

    store.dispatch({
      type: '[Global Config] Update Global Config Section',
      sectionKey: 'reminder',
      sectionCfg: { useAlarmStyleReminders: isEnabled },
      meta: {
        isPersistent: true,
        entityType: 'GLOBAL_CONFIG',
        entityId: 'reminder',
        opType: 'UPD',
      },
    });
  }, enabled);
};

const isAlarmStyleReminderConfigEnabled = async (
  page: SimulatedE2EClient['page'],
): Promise<boolean> =>
  page.evaluate(() => {
    type RootState = {
      globalConfig: { reminder: { useAlarmStyleReminders?: boolean } };
    };
    type StoreLike = {
      subscribe: (next: (state: RootState) => void) => { unsubscribe: () => void };
    };
    let enabled = false;
    (
      window as unknown as { __e2eTestHelpers: { store: StoreLike } }
    ).__e2eTestHelpers.store
      .subscribe(
        (state) => (enabled = !!state.globalConfig.reminder.useAlarmStyleReminders),
      )
      .unsubscribe();
    return enabled;
  });

test.describe('@supersync alarm-style reminders stay local', () => {
  test('does not apply an older client’s synced alarm-style reminder setting', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const appUrl = baseURL || 'http://localhost:4242';
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      const user = await createTestUser(testRunId);
      const syncConfig = getSuperSyncConfig(user);

      clientA = await createSimulatedClient(browser, appUrl, 'A', testRunId);
      await clientA.sync.setupSuperSync(syncConfig);

      clientB = await createSimulatedClient(browser, appUrl, 'B', testRunId);
      await clientB.sync.setupSuperSync(syncConfig);

      await clientA.sync.syncAndWait();
      await clientB.sync.syncAndWait();
      await clientA.sync.syncAndWait();
      await clientB.sync.syncAndWait();

      expect(await isAlarmStyleReminderConfigEnabled(clientB.page)).toBe(false);

      // This is the persistent config action older clients emitted when the
      // Reminders checkbox was part of the synced global config.
      await setAlarmStyleReminderConfig(clientA.page, true);
      await clientA.sync.syncAndWait();
      await clientB.sync.syncAndWait();

      await expect
        .poll(() => isAlarmStyleReminderConfigEnabled(clientB!.page))
        .toBe(false);
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });
});

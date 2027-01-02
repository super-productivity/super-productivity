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

const setDeviceAlarmStyleReminderSetting = async (
  client: SimulatedE2EClient,
  enabled: boolean,
): Promise<void> => {
  await client.page.evaluate((isEnabled) => {
    localStorage.setItem(
      'sp_reminder_local_settings',
      JSON.stringify({ useAlarmStyleReminders: isEnabled }),
    );
  }, enabled);
  await client.page.reload();
  await client.workView.waitForTaskList();
};

const getLegacyAlarmStyleReminderConfig = async (
  page: SimulatedE2EClient['page'],
): Promise<boolean | undefined> =>
  page.evaluate(() => {
    type RootState = {
      globalConfig: { reminder: { useAlarmStyleReminders?: boolean } };
    };
    type StoreLike = {
      subscribe: (next: (state: RootState) => void) => { unsubscribe: () => void };
    };
    let enabled: boolean | undefined;
    (
      window as unknown as { __e2eTestHelpers: { store: StoreLike } }
    ).__e2eTestHelpers.store
      .subscribe(
        (state) => (enabled = state.globalConfig.reminder.useAlarmStyleReminders),
      )
      .unsubscribe();
    return enabled;
  });

const isDeviceAlarmStyleReminderSettingEnabled = async (
  page: SimulatedE2EClient['page'],
): Promise<boolean> =>
  page.evaluate(() => {
    const raw = localStorage.getItem('sp_reminder_local_settings');
    const settings = raw
      ? (JSON.parse(raw) as { useAlarmStyleReminders?: boolean })
      : undefined;
    return settings?.useAlarmStyleReminders === true;
  });

test.describe('@supersync alarm-style reminders stay local', () => {
  test('receives legacy config without syncing either device-local setting', async ({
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

      await setDeviceAlarmStyleReminderSetting(clientA, true);
      await setDeviceAlarmStyleReminderSetting(clientB, true);

      // This is the persistent config action older clients emitted when the
      // Reminders checkbox was part of the synced global config. Its arrival
      // is asserted separately from the local setting below.
      await setAlarmStyleReminderConfig(clientA.page, false);
      await clientA.sync.syncAndWait();
      await clientB.sync.syncAndWait();

      await expect
        .poll(() => getLegacyAlarmStyleReminderConfig(clientB!.page))
        .toBe(false);
      expect(await isDeviceAlarmStyleReminderSettingEnabled(clientB.page)).toBe(true);

      await setDeviceAlarmStyleReminderSetting(clientA, false);
      await clientA.sync.syncAndWait();
      await clientB.sync.syncAndWait();

      expect(await isDeviceAlarmStyleReminderSettingEnabled(clientA.page)).toBe(false);
      expect(await isDeviceAlarmStyleReminderSettingEnabled(clientB.page)).toBe(true);
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });
});

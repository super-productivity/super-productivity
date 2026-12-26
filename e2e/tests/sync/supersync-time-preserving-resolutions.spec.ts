import { test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
} from '../../utils/supersync-helpers';
import {
  blockBackgroundSync,
  runAppointmentVsTrackingScenario,
  runDeleteAfterCrossingEditsScenario,
  runDoneVsTrackedPlanScenario,
  runDoneVsUnscheduleVsTrackingScenario,
  runReminderClearScenario,
  runThreeTrackerScenario,
  runIncomingNotesScenario,
  type JoinResolutionClient,
} from '../../utils/time-preserving-resolution-helpers';
import type { Browser } from '@playwright/test';

const createJoin = async (
  browser: Browser,
  baseURL: string,
  testRunId: string,
): Promise<JoinResolutionClient> => {
  const config = getSuperSyncConfig(await createTestUser(testRunId));
  return async (name) => {
    const client = await createSimulatedClient(browser, baseURL, name, testRunId);
    await client.page.evaluate(blockBackgroundSync);
    await client.page.addInitScript(blockBackgroundSync);
    await client.sync.setupSuperSync(config);
    return {
      page: client.page,
      workView: client.workView,
      sync: () => client.sync.syncAndWait(),
      close: () => closeClient(client),
    };
  };
};

test.describe('@supersync time-preserving conflict resolution', () => {
  for (const firstSync of ['A', 'B'] as const) {
    test(`${firstSync}-first three trackers preserve all 9000 ms`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);
      await runThreeTrackerScenario(
        await createJoin(browser, baseURL!, testRunId),
        `ThreeTrackers-${testRunId}`,
        firstSync,
      );
    });
    test(`${firstSync}-first three trackers preserve child and parent totals`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);
      await runThreeTrackerScenario(
        await createJoin(browser, baseURL!, testRunId),
        `ThreeChildTrackers-${testRunId}`,
        firstSync,
        true,
      );
    });
    test(`${firstSync}-first a winning plan clears scheduled time and reminder everywhere`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);
      const join = await createJoin(browser, baseURL!, testRunId);
      await runReminderClearScenario(join, `TimePreserving-${testRunId}`, firstSync);
    });
  }
  test('simultaneous resolvers preserve all three tracker contributions', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(300000);
    await runThreeTrackerScenario(
      await createJoin(browser, baseURL!, testRunId),
      `SimultaneousTrackers-${testRunId}`,
      'simultaneous',
    );
  });
  test('conflict resolution preserves concurrent downloaded notes', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(300000);
    await runIncomingNotesScenario(
      await createJoin(browser, baseURL!, testRunId),
      `IncomingNotes-${testRunId}`,
    );
  });
  for (const isDoneNewer of [false, true]) {
    test(`done ${isDoneNewer ? 'newer' : 'older'}: done, tracked add to Today and time all survive`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);
      await runDoneVsTrackedPlanScenario(
        await createJoin(browser, baseURL!, testRunId),
        `DoneVsTrackedPlan-${testRunId}`,
        isDoneNewer,
      );
    });
    for (const firstSync of ['A', 'B'] as const) {
      test(`${firstSync}-first, done ${isDoneNewer ? 'newer' : 'older'}: a completed task with a reminder keeps the time of another device`, async ({
        browser,
        baseURL,
        testRunId,
      }) => {
        test.setTimeout(300000);
        await runAppointmentVsTrackingScenario(
          await createJoin(browser, baseURL!, testRunId),
          `DoneWithReminder-${testRunId}`,
          'done',
          isDoneNewer,
          firstSync,
        );
      });
    }
  }
  for (const firstSync of ['A', 'B'] as const) {
    test(`${firstSync}-first a task scheduled for a time keeps the time tracked on another device`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);
      await runAppointmentVsTrackingScenario(
        await createJoin(browser, baseURL!, testRunId),
        `Scheduled-${testRunId}`,
        'schedule',
        firstSync === 'B',
        firstSync,
      );
    });
  }
  test('a task scheduled anew, tracked and completed keeps the time that another device goes on tracking', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(300000);
    await runAppointmentVsTrackingScenario(
      await createJoin(browser, baseURL!, testRunId),
      `ScheduledTrackedDone-${testRunId}`,
      'schedule',
      true,
      'A',
      true,
    );
  });
  for (const firstSync of ['B', 'C'] as const) {
    test(`${firstSync}-first a done, a cleared day and tracked time of three devices end the same everywhere`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);
      await runDoneVsUnscheduleVsTrackingScenario(
        await createJoin(browser, baseURL!, testRunId),
        `DoneVsUnschedule-${testRunId}`,
        firstSync,
      );
    });
  }
  test('a task deleted after two devices edited it stays deleted beside tracked time', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(300000);
    await runDeleteAfterCrossingEditsScenario(
      await createJoin(browser, baseURL!, testRunId),
      `CrossingEdits-${testRunId}`,
      true,
    );
  });
});

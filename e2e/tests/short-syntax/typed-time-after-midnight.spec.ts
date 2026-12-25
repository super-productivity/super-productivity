import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { flushPendingWrites } from '../../utils/waits';

const readTimeSpentOnDay = (
  page: Page,
  title: string,
): Promise<Record<string, number> | undefined> =>
  page.evaluate((searched) => {
    type State = {
      tasks: {
        entities: Record<
          string,
          { title: string; timeSpentOnDay: Record<string, number> }
        >;
      };
    };
    let result: Record<string, number> | undefined;
    (
      window as unknown as {
        __e2eTestHelpers: {
          store: { subscribe: (cb: (s: State) => void) => { unsubscribe: () => void } };
        };
      }
    ).__e2eTestHelpers.store
      .subscribe((s) => {
        result = Object.values(s.tasks.entities).find((t) =>
          t.title.includes(searched),
        )?.timeSpentOnDay;
      })
      .unsubscribe();
    return result;
  }, title);

// With a start of the next day at 04:00, one in the morning still belongs to the day
// before. Tracked time was booked there, but typed time went to the calendar day.
test('books typed time on the day the app is still on after midnight', async ({
  page,
  workViewPage,
}) => {
  // Install the clock before app timers exist, see reminder-tomorrow-logical-day.spec.ts
  await page.goto('about:blank');
  await page.clock.setSystemTime(new Date('2026-06-16T01:00:00'));
  await page.goto('/');
  await workViewPage.waitForTaskList();
  await page.evaluate(() => {
    (
      window as unknown as {
        __e2eTestHelpers: { store: { dispatch: (action: unknown) => void } };
      }
    ).__e2eTestHelpers.store.dispatch({
      type: '[Global Config] Update Global Config Section',
      sectionKey: 'misc',
      sectionCfg: { startOfNextDayTime: '04:00' },
      isSkipSnack: true,
      meta: {
        isPersistent: true,
        entityType: 'GLOBAL_CONFIG',
        entityId: 'misc',
        opType: 'UPD',
      },
    });
  });

  await workViewPage.addTask('Night work 10m/1h');
  await expect
    .poll(() => readTimeSpentOnDay(page, 'Night work'))
    .toEqual({ ['2026-06-15']: 600000 });

  // Typed into the title of an existing task
  await page.locator('task task-title .display-value').click();
  const input = page.locator('task task-title textarea');
  await input.fill('Night work 20m/1h');
  await input.press('Enter');
  await expect
    .poll(() => readTimeSpentOnDay(page, 'Night work'))
    .toEqual({ ['2026-06-15']: 1200000 });
  await flushPendingWrites(page);
});

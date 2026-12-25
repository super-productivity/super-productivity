import { expect, type Page } from '@playwright/test';
import { getStoreSummary } from './audit-error-paths-helpers';
import { openRecurDialog, saveRecurDialog } from './recurring-task-helpers';
import { openTaskDetailPanel } from './schedule-task-helper';
import { waitForAppReady, waitForMenuSettled } from './waits';

/**
 * A plans today's copy of a daily repeating task for tomorrow. B adds the same
 * copy (`rpt_<cfgId>_<day>`) itself, before it has seen A's ops. B changed
 * nothing, so A's plan has to win on every device. Like #11645, with a plan
 * instead of tracked time. Provider-neutral: the specs bring their own clients.
 */

export interface CrossingClient {
  page: Page;
  sync: () => Promise<void>;
}

// A future year, or the reminder check would open dialogs over the UI.
const TODAY = '2030-06-16';
const TOMORROW = '2030-06-17';

const dueDay = (
  { page }: CrossingClient,
  taskId: string,
): Promise<string | null | undefined> =>
  page.evaluate((id) => {
    type Root = { tasks: { entities: Record<string, { dueDay?: string | null }> } };
    type Store = { subscribe: (n: (s: Root) => void) => { unsubscribe: () => void } };
    const store = (window as unknown as { __e2eTestHelpers: { store: Store } })
      .__e2eTestHelpers.store;
    let root: Root | undefined;
    store.subscribe((s) => (root = s)).unsubscribe();
    return root!.tasks.entities[id]?.dueDay;
  }, taskId);

const undoneCopy = (
  { page }: CrossingClient,
  title: string,
): ReturnType<CrossingClient['page']['locator']> =>
  page.locator(`task:not(.isDone):not(.ng-animating):has-text("${title}")`).first();

/** Finishes yesterday's copy, passes midnight and waits for today's. */
const startDay = async (
  client: CrossingClient,
  title: string,
  time: string,
): Promise<void> => {
  const { page } = client;
  const previous = undoneCopy(client, title);
  const previousId = await previous.getAttribute('data-task-id');
  await previous.locator('.first-line').first().focus();
  await previous.press('d');
  await expect
    .poll(() => page.locator(`task[data-task-id="${previousId}"].isDone`).count())
    .toBeGreaterThan(0);
  await page.clock.setSystemTime(new Date(`${TODAY}T${time}:00`));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(undoneCopy(client, title)).toBeVisible({ timeout: 60000 });
};

/** "Tomorrow" in the date row of the task's context menu. */
const planForTomorrow = async (
  client: CrossingClient,
  title: string,
  taskId: string,
): Promise<void> => {
  const { page } = client;
  await undoneCopy(client, title).click({ button: 'right' });
  await waitForMenuSettled(page);
  await page
    .locator('.mat-mdc-menu-panel')
    .first()
    .getByRole('group', { name: 'Date' })
    .getByRole('button', { name: 'Tomorrow', exact: true })
    .click();
  await expect.poll(() => dueDay(client, taskId)).toBe(TOMORROW);
};

export interface PlanScenario {
  isPlannedBeforeBAdds: boolean;
  isAFirst: boolean;
}

export const PLAN_SCENARIOS: readonly PlanScenario[] = [true, false].flatMap(
  (isPlannedBeforeBAdds) =>
    [true, false].map((isAFirst) => ({ isPlannedBeforeBAdds, isAFirst })),
);

export const planScenarioName = ({
  isPlannedBeforeBAdds,
  isAFirst,
}: PlanScenario): string =>
  `A plans ${isPlannedBeforeBAdds ? 'before' : 'after'} B adds its copy, ${isAFirst ? 'A' : 'B'} syncs first`;

export const expectPlanOfRepeatInstanceToWin = async (
  { isPlannedBeforeBAdds, isAFirst }: PlanScenario,
  title: string,
  join: (name: string, time: string) => Promise<CrossingClient>,
  addTask: (page: Page, title: string) => Promise<void>,
): Promise<void> => {
  const a = await join('A', '2030-06-15T15:00:00');
  await addTask(a.page, title);
  await openTaskDetailPanel(a.page, undoneCopy(a, title));
  await openRecurDialog(a.page);
  await saveRecurDialog(a.page);
  await a.page.keyboard.press('Escape');
  await expect(a.page.locator('.right-panel')).toHaveCount(0);
  await a.sync();
  const b = await join('B', '2030-06-15T15:00:00');
  await b.sync();
  await expect(undoneCopy(b, title)).toBeVisible();

  await startDay(a, title, '08:00');
  const id = (await getStoreSummary(a.page)).tasks.find(
    (t) => t.title.includes(title) && !t.isDone,
  )!.id;
  expect(id).toMatch(/^rpt_/);
  const plan = async (): Promise<void> => {
    await planForTomorrow(a, title, id);
    if (isAFirst) await a.sync();
  };
  if (isPlannedBeforeBAdds) await plan();
  await startDay(b, title, '09:00');
  expect(await dueDay(b, id)).toBe(TODAY);
  if (!isPlannedBeforeBAdds) {
    await a.page.clock.setSystemTime(new Date(`${TODAY}T10:00:00`));
    await plan();
  }

  for (let round = 0; round < 3; round++) {
    await b.sync();
    await a.sync();
  }
  const c = await join('C', `${TODAY}T11:00:00`);
  await c.sync();
  const days = (): Promise<unknown[]> =>
    Promise.all([a, b, c].map((client) => dueDay(client, id)));
  console.log(`[plan] days on A, B, C: ${await days()}`);
  expect(await days()).toEqual([TOMORROW, TOMORROW, TOMORROW]);
  for (const { page } of [a, b]) {
    await page.reload();
    await waitForAppReady(page, { ensureRoute: false });
  }
  expect(await days()).toEqual([TOMORROW, TOMORROW, TOMORROW]);
};

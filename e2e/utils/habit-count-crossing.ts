import { expect, type Page } from '@playwright/test';
import { getStoreCounterByTitle } from './audit-concurrency-helpers';

/**
 * Two devices count the same habit before they see each other's change. Both
 * counts have to add up on every device, whichever device counted last or syncs
 * first. Click counters only: a stopwatch keeps last-write-wins.
 * Provider-neutral: the specs bring their own clients.
 */

export interface CrossingClient {
  page: Page;
  sync: () => Promise<void>;
}

export const createHabit = async (
  { page }: CrossingClient,
  title: string,
): Promise<void> => {
  await page.goto('/#/habits');
  await page.locator('.add-habit-btn').click();
  const dialog = page.locator('dialog-simple-counter-edit-settings');
  await dialog.locator('formly-form input').first().fill(title);
  // Wait for the dialog animation to settle before opening the select.
  await page.waitForTimeout(500);
  await dialog.locator('mat-select').first().click();
  await page.locator(`mat-option:has-text("Click Counter")`).click();
  await dialog.locator('button[type="submit"]').click();
  await dialog.waitFor({ state: 'hidden' });
  await page.goto('/#/tag/TODAY/tasks');
};

const habitButton = ({
  page,
}: CrossingClient): ReturnType<CrossingClient['page']['locator']> =>
  page
    .locator('.counters-action-group simple-counter-button')
    .last()
    .locator('.main-btn');

export const habitLabel = ({
  page,
}: CrossingClient): ReturnType<CrossingClient['page']['locator']> =>
  page.locator('.counters-action-group simple-counter-button').last().locator('.label');

/** Counts through the UI alone: a released bundle exposes no store. */
export const addCounts = async (client: CrossingClient, times: number): Promise<void> => {
  for (let i = 1; i <= times; i++) {
    await habitButton(client).click();
    await expect(habitLabel(client)).toHaveText(`${i}`);
  }
};

const total = async (client: CrossingClient, title: string): Promise<number> =>
  Object.values((await getStoreCounterByTitle(client, title))?.countOnDay ?? {}).reduce(
    (sum, value) => sum + value,
    0,
  );

const tap = async (
  client: CrossingClient,
  title: string,
  times: number,
): Promise<void> => {
  for (let i = 0; i < times; i++) {
    const before = await total(client, title);
    await habitButton(client).click();
    await expect.poll(() => total(client, title)).toBe(before + 1);
  }
};

export interface HabitScenario {
  /** Taps on A, then on B. */
  taps: readonly [number, number];
  isAFirst: boolean;
}

export const HABIT_SCENARIOS: readonly HabitScenario[] = [true, false].flatMap(
  (isAFirst): HabitScenario[] => [
    { taps: [1, 1], isAFirst },
    { taps: [2, 1], isAFirst },
  ],
);

export const habitScenarioName = ({ taps, isAFirst }: HabitScenario): string =>
  `${taps.join(' and ')}, ${isAFirst ? 'older' : 'newer'} syncs first`;

export const expectHabitCountsToAddUp = async (
  { taps, isAFirst }: HabitScenario,
  title: string,
  join: (name: string) => Promise<CrossingClient>,
): Promise<void> => {
  const a = await join('A');
  await createHabit(a, title);
  await a.sync();
  const b = await join('B');
  await b.sync();
  await expect
    .poll(async () => (await getStoreCounterByTitle(b, title))?.id)
    .toBeTruthy();

  await tap(a, title, taps[0]);
  await tap(b, title, taps[1]);
  const counted = [await total(a, title), await total(b, title)];
  const expected = counted[0] + counted[1];

  for (let round = 0; round < 3; round++) {
    for (const client of isAFirst ? [a, b] : [b, a]) await client.sync();
  }
  const c = await join('C');
  await c.sync();
  const totals = await Promise.all([a, b, c].map((client) => total(client, title)));
  console.log(`[habit] counted ${counted}, after sync ${totals}`);
  expect(totals).toEqual([expected, expected, expected]);
};

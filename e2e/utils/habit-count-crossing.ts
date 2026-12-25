import { expect, type Page } from '@playwright/test';
import { getStoreCounterByTitle } from './audit-concurrency-helpers';

/**
 * Two devices count the same habit before they see each other's change. Both
 * counts have to add up on every device, whichever device counted last or syncs
 * first. Provider-neutral: the specs bring their own clients.
 */

export interface CrossingClient {
  page: Page;
  sync: () => Promise<void>;
}

type CounterType = 'Click Counter' | 'Stopwatch';

export const createHabit = async (
  { page }: CrossingClient,
  title: string,
  type: CounterType,
): Promise<void> => {
  await page.goto('/#/habits');
  await page.locator('.add-habit-btn').click();
  const dialog = page.locator('dialog-simple-counter-edit-settings');
  await dialog.locator('formly-form input').first().fill(title);
  // Wait for the dialog animation to settle before opening the select.
  await page.waitForTimeout(500);
  await dialog.locator('mat-select').first().click();
  await page.locator(`mat-option:has-text("${type}")`).click();
  if (type === 'Stopwatch') {
    // Its streak goal has no default, so the form would not submit.
    await dialog.getByRole('switch', { name: 'Track streaks' }).click();
  }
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

const runStopwatch = async (client: CrossingClient, title: string): Promise<void> => {
  await habitButton(client).click();
  await expect.poll(() => total(client, title)).toBeGreaterThanOrEqual(2000);
  await habitButton(client).click();
  // Let the stop flush its total.
  await client.page.waitForTimeout(500);
};

export interface HabitScenario {
  type: CounterType;
  /** Taps on A, then on B. */
  taps: readonly [number, number];
  isAFirst: boolean;
}

export const HABIT_SCENARIOS: readonly HabitScenario[] = [true, false].flatMap(
  (isAFirst): HabitScenario[] => [
    { type: 'Click Counter', taps: [1, 1], isAFirst },
    { type: 'Click Counter', taps: [2, 1], isAFirst },
    { type: 'Stopwatch', taps: [1, 1], isAFirst },
  ],
);

export const habitScenarioName = ({ type, taps, isAFirst }: HabitScenario): string =>
  `${type}, ${type === 'Stopwatch' ? 'both run' : taps.join(' and ')}, ${isAFirst ? 'older' : 'newer'} syncs first`;

export const expectHabitCountsToAddUp = async (
  { type, taps, isAFirst }: HabitScenario,
  title: string,
  join: (name: string) => Promise<CrossingClient>,
): Promise<void> => {
  const a = await join('A');
  await createHabit(a, title, type);
  await a.sync();
  const b = await join('B');
  await b.sync();
  await expect
    .poll(async () => (await getStoreCounterByTitle(b, title))?.id)
    .toBeTruthy();

  if (type === 'Click Counter') {
    await tap(a, title, taps[0]);
    await tap(b, title, taps[1]);
  } else {
    await runStopwatch(a, title);
    await runStopwatch(b, title);
  }
  const counted = [await total(a, title), await total(b, title)];
  const expected = counted[0] + counted[1];

  for (let round = 0; round < 3; round++) {
    for (const client of isAFirst ? [a, b] : [b, a]) await client.sync();
  }
  const c = await join('C');
  await c.sync();
  const totals = await Promise.all([a, b, c].map((client) => total(client, title)));
  console.log(`[habit] ${type}: counted ${counted}, after sync ${totals}`);
  expect(totals).toEqual([expected, expected, expected]);
};

/**
 * A's stopwatch still runs while the merge arrives. The merge holds its unsent
 * time already, so the next conflict must not add that time again.
 */
export const expectRunningStopwatchToCountOnce = async (
  title: string,
  join: (name: string) => Promise<CrossingClient>,
): Promise<void> => {
  const a = await join('A');
  await createHabit(a, title, 'Stopwatch');
  await a.sync();
  const b = await join('B');
  await b.sync();

  // A has a pending count and unsent time on top of it.
  await runStopwatch(a, title);
  await runStopwatch(b, title);
  await b.sync();
  const b1 = await total(b, title);
  await habitButton(a).click();
  await expect.poll(() => total(a, title)).toBeGreaterThanOrEqual(6000);
  const a1 = await total(a, title);
  await a.sync();
  const merged = await total(a, title);
  expect(merged).toBeGreaterThanOrEqual(a1 + b1);

  // Both count on, without having seen each other's.
  await b.sync();
  const bBefore = await total(b, title);
  await habitButton(b).click();
  await expect.poll(() => total(b, title)).toBeGreaterThanOrEqual(bBefore + 2000);
  await habitButton(b).click();
  await expect.poll(() => total(a, title)).toBeGreaterThanOrEqual(merged + 2000);
  await habitButton(a).click();
  await a.page.waitForTimeout(500);
  const expected = (await total(a, title)) + (await total(b, title)) - bBefore;

  for (let round = 0; round < 3; round++) {
    await b.sync();
    await a.sync();
  }
  const totals = [await total(a, title), await total(b, title)];
  console.log(`[habit] running stopwatch: expected ${expected}, after sync ${totals}`);
  expect(totals).toEqual([expected, expected]);
};

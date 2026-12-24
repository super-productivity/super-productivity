import { expect, type Page } from '@playwright/test';
import { getSubtaskElement, type SimulatedE2EClient } from './supersync-helpers';

type Task = {
  id: string;
  title: string;
  timeSpent: number;
  timeSpentOnDay: Record<string, number>;
  timeEstimate: number;
};
type E2EStore = {
  subscribe: (cb: (state: { tasks: { entities: Record<string, Task> } }) => void) => {
    unsubscribe: () => void;
  };
  dispatch: (action: unknown) => void;
};
export type TaskTimes = Pick<Task, 'timeSpent' | 'timeSpentOnDay' | 'timeEstimate'>;

/** The stored time and estimate of the task whose title contains `name`. */
export const readTaskTimes = (page: Page, name: string): Promise<TaskTimes> =>
  page.evaluate((title) => {
    const { store } = (window as unknown as { __e2eTestHelpers: { store: E2EStore } })
      .__e2eTestHelpers;
    let entities: Record<string, Task> = {};
    store.subscribe((state) => (entities = state.tasks.entities)).unsubscribe();
    const task = Object.values(entities).find((t) => t.title.includes(title));
    if (!task) throw new Error(`Task not found: ${title}`);
    const { timeSpent, timeSpentOnDay, timeEstimate } = task;
    return { timeSpent, timeSpentOnDay, timeEstimate };
  }, name);

/** The action the estimate dialog dispatches. */
export const setTaskEstimate = (
  page: Page,
  name: string,
  timeEstimate: number,
): Promise<void> =>
  page.evaluate(
    ([title, estimate]) => {
      const { store } = (window as unknown as { __e2eTestHelpers: { store: E2EStore } })
        .__e2eTestHelpers;
      let entities: Record<string, Task> = {};
      store.subscribe((state) => (entities = state.tasks.entities)).unsubscribe();
      const { id } = Object.values(entities).find((t) =>
        t.title.includes(title as string),
      )!;
      store.dispatch({
        type: '[Task Shared] updateTask',
        task: { id, changes: { timeEstimate: estimate } },
        meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
      });
    },
    [name, timeEstimate] as const,
  );

/** Deletes the subtask with the keyboard. */
export const deleteSubtask = async (
  client: Pick<SimulatedE2EClient, 'page'>,
  name: string,
): Promise<void> => {
  const subtask = getSubtaskElement(client, name);
  await subtask.first().focus();
  await client.page.keyboard.press('Backspace');
  await client.page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  await expect(subtask).toHaveCount(0);
};

/** Deletes the subtask, then clicks Undo in the message. */
export const deleteSubtaskAndUndo = async (
  client: Pick<SimulatedE2EClient, 'page'>,
  name: string,
): Promise<void> => {
  await deleteSubtask(client, name);
  // Other messages have an action too, such as the storage warning at startup.
  await client.page
    .locator('snack-custom')
    .getByRole('button', { name: 'Undo', exact: true })
    .click();
  await expect(getSubtaskElement(client, name)).toHaveCount(1);
};

/** Today as the app stores it (YYYY-MM-DD). */
export const readDay = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const now = new Date();
    const pad = (n: number): string => `${n}`.padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  });

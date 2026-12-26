import { expect, test } from '../../fixtures/test.fixture';
import { recordTaskTimeDelta } from '../../utils/supersync-helpers';
import {
  deleteSubtaskAndUndo,
  readDay,
  readTaskTimes,
  setTaskEstimate,
} from '../../utils/undo-subtask-delete';
import { waitForAppReady, waitForStatePersistence } from '../../utils/waits';

const MINUTE = 60_000;

test.describe('Undo the delete of a subtask', () => {
  for (const siblings of [['Other'], []]) {
    test(`gives the main task its time and estimate back (${siblings.length} other subtasks)`, async ({
      page,
      workViewPage,
      taskPage,
      testPrefix,
    }) => {
      const parent = `${testPrefix}-Main`;
      const deleted = `${testPrefix}-Deleted`;
      await workViewPage.waitForTaskList();
      await workViewPage.addTask(parent);
      const parentRow = taskPage.getTaskByText(parent).first();
      const day = await readDay(page);
      for (const title of [...siblings.map((s) => `${testPrefix}-${s}`), deleted]) {
        await workViewPage.addSubTask(parentRow, title);
        await setTaskEstimate(page, title, 60 * MINUTE);
        await recordTaskTimeDelta({ page }, title, day, 10 * MINUTE);
        // Tracking leaves the parent's estimate; an estimate edit updates it.
        await setTaskEstimate(page, title, 30 * MINUTE);
      }
      const count = siblings.length + 1;
      const before = {
        timeSpent: count * 10 * MINUTE,
        timeSpentOnDay: { [day]: count * 10 * MINUTE },
        timeEstimate: count * 20 * MINUTE,
      };
      expect(await readTaskTimes(page, parent)).toEqual(before);

      await deleteSubtaskAndUndo({ page }, deleted);

      expect(await readTaskTimes(page, parent)).toEqual(before);
      await waitForStatePersistence(page);
      await page.reload();
      await waitForAppReady(page);
      expect(await readTaskTimes(page, parent)).toEqual(before);
    });
  }
});

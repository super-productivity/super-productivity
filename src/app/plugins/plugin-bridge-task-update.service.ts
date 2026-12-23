import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { selectTaskEntities } from '../features/tasks/store/task.selectors';
import { Task, TaskReminderOptionId } from '../features/tasks/task.model';
import { TaskService } from '../features/tasks/task.service';
import { withRemindAtForDueChange } from '../features/tasks/util/with-remind-at-for-due-change';
import { TaskSharedActions } from '../root-store/meta/task-shared.actions';

/**
 * Writes the plain fields of a plugin's `updateTask`. Split from
 * PluginBridgeService, which is at its size cap.
 */
@Injectable({ providedIn: 'root' })
export class PluginBridgeTaskUpdateService {
  private _store = inject(Store);
  private _taskService = inject(TaskService);

  /**
   * A reminder follows `dueWithTime`: it keeps its offset when the time moves and
   * goes with it (see `withRemindAtForDueChange`). A `remindAt` the plugin sets or
   * clears wins. A task without a reminder gets none, as importers set the times
   * of whole lists.
   */
  update(taskId: string, updates: Partial<Task>, isIgnoreShortSyntax: boolean): void {
    const task = this._store.selectSignal(selectTaskEntities)()[taskId];
    const { changes, isClearRemindAt } =
      task && !Object.hasOwn(updates, 'remindAt')
        ? withRemindAtForDueChange(task, updates, TaskReminderOptionId.DoNotRemind)
        : {
            changes: updates,
            isClearRemindAt: !!task?.remindAt && !updates.remindAt,
          };

    this._taskService.update(taskId, changes, isIgnoreShortSyntax);
    if (isClearRemindAt) {
      this._store.dispatch(
        TaskSharedActions.dismissReminderOnly({ id: taskId, isSkipSnack: true }),
      );
    }
  }
}

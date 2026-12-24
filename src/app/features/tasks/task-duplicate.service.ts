import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { TaskService } from './task.service';
import { TaskWithSubTasks } from './task.model';
import { PlannerActions } from '../planner/store/planner.actions';
import {
  getAddSubTaskCopyActions,
  getSubTaskCopies,
  getTaskCopyFields,
} from './util/copy-task';

@Injectable({
  providedIn: 'root',
})
export class TaskDuplicateService {
  private readonly _taskService = inject(TaskService);
  private readonly _store = inject(Store);

  duplicate(task: TaskWithSubTasks): string | null {
    if (task.parentId || task.isDone) {
      return null;
    }

    const now = Date.now();
    const taskId = this._taskService.add(
      `${task.title} (copy)`,
      false,
      {
        ...getTaskCopyFields({ ...task, isDone: false }, now),
        projectId: task.projectId || undefined,
      },
      false,
    );

    for (const { original: subTask, id, additional } of getSubTaskCopies(
      task.subTasks,
      taskId,
      now,
    )) {
      const subTaskObj = this._taskService.createNewTaskWithDefaults({
        id,
        title: subTask.title,
        additional: { ...additional, projectId: subTask.projectId },
      });
      getAddSubTaskCopyActions(subTaskObj, taskId).forEach((action) =>
        this._store.dispatch(action),
      );
      if (subTask.dueDay) {
        this._store.dispatch(
          PlannerActions.planTaskForDay({
            task: subTaskObj,
            day: subTask.dueDay,
          }),
        );
      }
    }

    return taskId;
  }
}

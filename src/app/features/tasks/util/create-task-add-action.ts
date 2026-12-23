import { Store } from '@ngrx/store';
import { DateService } from '../../../core/date/date.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { WorkContextType } from '../../work-context/work-context.model';
import { Task } from '../task.model';
import { createAddSubTaskAction } from './create-add-sub-task-action';
import { getDeadlineAutoPlanFields } from './get-deadline-auto-plan-fields';

export const createTaskAddAction = (
  store: Store,
  dateService: DateService,
  {
    task,
    parentId,
    workContextId,
    workContextType,
    isAddToBacklog,
    isAddToBottom,
    isIgnoreShortSyntax,
  }: {
    task: Task;
    parentId?: string;
    workContextId: string;
    workContextType: WorkContextType;
    isAddToBacklog: boolean;
    isAddToBottom: boolean;
    isIgnoreShortSyntax: boolean;
  },
):
  | ReturnType<typeof TaskSharedActions.addTask>
  | ReturnType<typeof createAddSubTaskAction> => {
  if (parentId) {
    return createAddSubTaskAction(store, {
      task,
      parentId,
      ...(isIgnoreShortSyntax ? { isIgnoreShortSyntax: true } : {}),
    });
  }

  return TaskSharedActions.addTask({
    task,
    workContextId,
    workContextType,
    isAddToBacklog,
    isAddToBottom,
    ...(isIgnoreShortSyntax ? { isIgnoreShortSyntax: true } : {}),
    ...getDeadlineAutoPlanFields(dateService, task.deadlineDay, task.deadlineWithTime),
  });
};

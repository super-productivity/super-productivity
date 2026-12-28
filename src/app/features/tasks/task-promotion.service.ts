import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { Store } from '@ngrx/store';
import { DateService } from '../../core/date/date.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { getNestedPromotionTagIds } from '../../util/nested-task';
import { TODAY_TAG } from '../tag/tag.const';
import { WorkContextService } from '../work-context/work-context.service';
import { selectTaskEntities } from './store/task.selectors';
import { Task } from './task.model';
import { TaskService } from './task.service';

/** Turns a subtask into a parent task, keeping it on the list it was promoted from. */
@Injectable({ providedIn: 'root' })
export class TaskPromotionService {
  private readonly _store = inject(Store);
  private readonly _router = inject(Router);
  private readonly _workContextService = inject(WorkContextService);
  private readonly _dateService = inject(DateService);
  private readonly _taskService = inject(TaskService);
  private readonly _taskEntities = this._store.selectSignal(selectTaskEntities);

  /**
   * The tags an untagged subtask takes over: its parent's, plus the open tag
   * list's for a nested child listed there only. The op always carries them, so
   * that sync can read which tags the promotion writes.
   */
  getPromotionTagIds(task: Task): string[] | undefined {
    const id = this._openTagListId();
    const entities = this._taskEntities();
    return (
      (id && id !== TODAY_TAG.id
        ? getNestedPromotionTagIds(task, entities, id)
        : undefined) ?? entities[task.parentId as string]?.tagIds
    );
  }

  /** Whether a subtask promoted now is planned for today: only on the Today list. */
  isTodayListOpen(): boolean {
    return this._openTagListId() === TODAY_TAG.id;
  }

  async convertToMainTask(task: Task): Promise<void> {
    // Read the open list before awaiting, so a route change meanwhile can't affect it.
    const promotionTagIds = this.getPromotionTagIds(task);
    const isPlanForToday = this.isTodayListOpen();
    const parent = await this._taskService
      .getByIdOnce$(task.parentId as string)
      .toPromise();
    this._store.dispatch(
      TaskSharedActions.convertToMainTask({
        task,
        parentTagIds: promotionTagIds ?? parent.tagIds,
        isPlanForToday,
        today: this._dateService.todayStr(),
        modified: Date.now(),
      }),
    );
  }

  // Boards retain the previous work context, so trust it only on its own list.
  private _openTagListId(): string | undefined {
    const id = this._workContextService.activeWorkContextId;
    return id && this._router.url.startsWith(`/tag/${id}/tasks`) ? id : undefined;
  }
}

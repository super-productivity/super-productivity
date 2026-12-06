import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { first, take } from 'rxjs/operators';
import { TaskService } from './task.service';
import {
  moveSubTaskDown,
  moveSubTaskToBottom,
  moveSubTaskToTop,
  moveSubTaskUp,
} from './store/task.actions';
import { RootState } from '../../root-store/root-state';
import { WorkContextService } from '../work-context/work-context.service';
import { WorkContextType } from '../work-context/work-context.model';
import {
  moveTaskDownInTodayList,
  moveTaskToBottomInTodayList,
  moveTaskToTopInTodayList,
  moveTaskUpInTodayList,
} from '../work-context/store/work-context-meta.actions';
import {
  moveProjectTaskDownInBacklogList,
  moveProjectTaskToBottomInBacklogList,
  moveProjectTaskToTopInBacklogList,
  moveProjectTaskUpInBacklogList,
} from '../project/store/project.actions';

@Injectable({
  providedIn: 'root',
})
export class TaskOrderingService {
  private readonly _store = inject<Store<RootState>>(Store);
  private readonly _workContextService = inject(WorkContextService);
  private readonly _taskService = inject(TaskService);

  async moveUp(
    id: string,
    parentId: string | null = null,
    isBacklog: boolean,
  ): Promise<void> {
    const allMainTaskIds = [
      ...(await this._workContextService.mainListTaskIds$.pipe(first()).toPromise()),
      ...(await this._workContextService.backlogTaskIds$.pipe(first()).toPromise()),
    ];
    const isSubTaskAsMain = parentId && allMainTaskIds.includes(id);

    if (parentId && !isSubTaskAsMain) {
      const parentTask = await this._taskService.getByIdOnce$(parentId).toPromise();
      if (parentTask.subTaskIds[0] === id) {
        return await this.moveUp(parentId, undefined, false);
      } else {
        this._store.dispatch(moveSubTaskUp({ id, parentId }));
      }
    } else {
      const workContextId = this._workContextService.activeWorkContextId as string;
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;

      if (isBacklog) {
        const undoneBacklogTaskIds = await this._workContextService.undoneBacklogTaskIds$
          .pipe(take(1))
          .toPromise();
        if (!undoneBacklogTaskIds) {
          throw new Error('No undoneBacklogTaskIds found');
        }
        this._store.dispatch(
          moveProjectTaskUpInBacklogList({
            taskId: id,
            workContextId,
            doneBacklogTaskIds: undoneBacklogTaskIds,
          }),
        );
      } else {
        const undoneTaskIds = await this._workContextService.undoneTaskIds$
          .pipe(take(1))
          .toPromise();
        this._store.dispatch(
          moveTaskUpInTodayList({
            taskId: id,
            workContextType,
            workContextId,
            doneTaskIds: undoneTaskIds,
          }),
        );
      }
    }
  }

  async moveDown(
    id: string,
    parentId: string | null = null,
    isBacklog: boolean,
  ): Promise<void> {
    const allMainTaskIds = [
      ...(await this._workContextService.mainListTaskIds$.pipe(first()).toPromise()),
      ...(await this._workContextService.backlogTaskIds$.pipe(first()).toPromise()),
    ];
    const isSubTaskAsMain = parentId && allMainTaskIds.includes(id);

    if (parentId && !isSubTaskAsMain) {
      const parentTask = await this._taskService.getByIdOnce$(parentId).toPromise();
      if (parentTask.subTaskIds[parentTask.subTaskIds.length - 1] === id) {
        return await this.moveDown(parentId, undefined, false);
      } else {
        this._store.dispatch(moveSubTaskDown({ id, parentId }));
      }
    } else {
      const workContextId = this._workContextService.activeWorkContextId as string;
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;

      if (isBacklog) {
        const undoneBacklogTaskIds = await this._workContextService.undoneBacklogTaskIds$
          .pipe(take(1))
          .toPromise();
        if (!undoneBacklogTaskIds) {
          throw new Error('No undoneBacklogTaskIds found');
        }
        this._store.dispatch(
          moveProjectTaskDownInBacklogList({
            taskId: id,
            workContextId,
            doneBacklogTaskIds: undoneBacklogTaskIds,
          }),
        );
      } else {
        const undoneTaskIds = await this._workContextService.undoneTaskIds$
          .pipe(take(1))
          .toPromise();
        this._store.dispatch(
          moveTaskDownInTodayList({
            taskId: id,
            workContextType,
            workContextId,
            doneTaskIds: undoneTaskIds,
          }),
        );
      }
    }
  }

  moveToTop(id: string, parentId: string | null = null, isBacklog: boolean): void {
    if (parentId) {
      this._store.dispatch(moveSubTaskToTop({ id, parentId }));
    } else {
      const workContextId = this._workContextService.activeWorkContextId as string;
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;

      if (isBacklog) {
        this._workContextService.undoneBacklogTaskIds$
          .pipe(take(1))
          .subscribe((undoneBacklogTaskIds) => {
            if (!undoneBacklogTaskIds) {
              throw new Error('No undoneBacklogTaskIds found');
            }
            this._store.dispatch(
              moveProjectTaskToTopInBacklogList({
                taskId: id,
                workContextId,
                doneBacklogTaskIds: undoneBacklogTaskIds,
              }),
            );
          });
      } else {
        this._workContextService.undoneTaskIds$
          .pipe(take(1))
          .subscribe((undoneTaskIds) => {
            this._store.dispatch(
              moveTaskToTopInTodayList({
                taskId: id,
                workContextType,
                workContextId,
                doneTaskIds: undoneTaskIds,
              }),
            );
          });
      }
    }
  }

  moveToBottom(id: string, parentId: string | null = null, isBacklog: boolean): void {
    if (parentId) {
      this._store.dispatch(moveSubTaskToBottom({ id, parentId }));
    } else {
      const workContextId = this._workContextService.activeWorkContextId as string;
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;

      if (isBacklog) {
        this._workContextService.undoneBacklogTaskIds$
          .pipe(take(1))
          .subscribe((undoneBacklogTaskIds) => {
            if (!undoneBacklogTaskIds) {
              throw new Error('No undoneBacklogTaskIds found');
            }
            this._store.dispatch(
              moveProjectTaskToBottomInBacklogList({
                taskId: id,
                workContextId,
                doneBacklogTaskIds: undoneBacklogTaskIds,
              }),
            );
          });
      } else {
        this._workContextService.undoneTaskIds$
          .pipe(take(1))
          .subscribe((undoneTaskIds) => {
            this._store.dispatch(
              moveTaskToBottomInTodayList({
                taskId: id,
                workContextType,
                workContextId,
                doneTaskIds: undoneTaskIds,
              }),
            );
          });
      }
    }
  }
}

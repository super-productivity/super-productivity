import { inject, Injectable } from '@angular/core';
import { createEffect } from '@ngrx/effects';
import { Action, Store } from '@ngrx/store';
import { EMPTY, from, Observable, merge, of, defer } from 'rxjs';
import {
  catchError,
  concatMap,
  distinctUntilChanged,
  filter,
  first,
  map,
  withLatestFrom,
} from 'rxjs/operators';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { IS_IOS_NATIVE } from '../../../util/is-native-platform';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import {
  addSubTask,
  setCurrentTask,
  unsetCurrentTask,
} from '../../tasks/store/task.actions';
import { selectCurrentTask } from '../../tasks/store/task.selectors';
import { Task } from '../../tasks/task.model';
import { iosInterface } from '../ios-interface';
import { IosLiveActivityService } from '../ios-live-activity.service';

export type IosLiveActivityTask = Pick<Task, 'id' | 'title'>;
export type IosLiveActivitySnapshot = IosLiveActivityTask | null;

const IOS_LIVE_ACTIVITY_SYNC_ACTION_TYPES = new Set<string>([
  loadAllData.type,
  setCurrentTask.type,
  unsetCurrentTask.type,
  addSubTask.type,
  TaskSharedActions.updateTask.type,
  TaskSharedActions.updateTasks.type,
  TaskSharedActions.deleteTask.type,
  TaskSharedActions.deleteTasks.type,
  TaskSharedActions.deleteProject.type,
  TaskSharedActions.moveToArchive.type,
]);

export const shouldSyncIosLiveActivityForAction = (action: Action): boolean =>
  IOS_LIVE_ACTIVITY_SYNC_ACTION_TYPES.has(action.type);

const toSnapshot = (task: IosLiveActivityTask | null): IosLiveActivitySnapshot =>
  task ? { id: task.id, title: task.title } : null;

const areSnapshotsEqual = (
  previous: IosLiveActivitySnapshot,
  current: IosLiveActivitySnapshot,
): boolean => previous?.id === current?.id && previous?.title === current?.title;

/**
 * Sync only the task identity/title snapshot. Time-spent ticks do not update
 * ActivityKit: SwiftUI renders elapsed time from the activity's start date.
 */
export const syncIosLiveActivityFromTriggers = (
  triggers$: Observable<unknown>,
  currentTask$: Observable<IosLiveActivityTask | null>,
  sync: (task: IosLiveActivitySnapshot) => Promise<void>,
): Observable<void> =>
  triggers$.pipe(
    withLatestFrom(currentTask$),
    map(([, task]) => toSnapshot(task)),
    distinctUntilChanged(areSnapshotsEqual),
    concatMap((task) => defer(() => from(sync(task))).pipe(catchError(() => EMPTY))),
  );

@Injectable()
export class IosLiveActivityEffects {
  private readonly _localActions = inject(LOCAL_ACTIONS);
  private readonly _store = inject(Store);
  private readonly _syncTrigger = inject(SyncTriggerService);
  private readonly _liveActivity = inject(IosLiveActivityService);

  syncOnLocalTaskChanges$ =
    IS_IOS_NATIVE &&
    createEffect(
      () =>
        syncIosLiveActivityFromTriggers(
          this._localActions.pipe(filter(shouldSyncIosLiveActivityForAction)),
          this._store.select(selectCurrentTask),
          (task) => this._liveActivity.syncCurrentTask(task),
        ),
      { dispatch: false },
    );

  syncOnLaunchOrResume$ =
    IS_IOS_NATIVE &&
    createEffect(
      () =>
        syncIosLiveActivityFromTriggers(
          merge(of(undefined), iosInterface.onResume$).pipe(
            concatMap(() => this._syncTrigger.afterInitialSyncDoneStrict$.pipe(first())),
          ),
          this._store.select(selectCurrentTask),
          (task) => this._liveActivity.syncCurrentTask(task),
        ),
      { dispatch: false },
    );
}

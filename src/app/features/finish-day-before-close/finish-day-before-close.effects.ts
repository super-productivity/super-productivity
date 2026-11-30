import { Injectable, inject } from '@angular/core';
import { BeforeCloseRequest } from '../../../../electron/shared-with-frontend/before-close.model';
import { createEffect } from '@ngrx/effects';
import { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ExecBeforeCloseService } from '../../core/electron/exec-before-close.service';
import { GlobalConfigService } from '../config/global-config.service';
import {
  concatMap,
  distinctUntilChanged,
  filter,
  map,
  switchMap,
  tap,
} from 'rxjs/operators';
import { IS_ELECTRON } from '../../app.constants';
import { combineLatest, EMPTY, Observable } from 'rxjs';
import { WorkContextService } from '../work-context/work-context.service';
import { Task } from '../tasks/task.model';
import { TaskService } from '../tasks/task.service';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { UiHelperService } from '../ui-helper/ui-helper.service';
import {
  DialogFinishDayBeforeCloseComponent,
  FinishDayBeforeCloseChoice,
  FinishDayBeforeCloseDialogData,
} from './dialog-finish-day-before-close/dialog-finish-day-before-close.component';

const EXEC_BEFORE_CLOSE_ID = 'FINISH_DAY_BEFORE_CLOSE_EFFECT';

@Injectable()
export class FinishDayBeforeCloseEffects {
  private _execBeforeCloseService = inject(ExecBeforeCloseService);
  private _globalConfigService = inject(GlobalConfigService);
  private _dataInitStateService = inject(DataInitStateService);
  private _taskService = inject(TaskService);
  private _workContextService = inject(WorkContextService);
  private _matDialog = inject(MatDialog);
  private _router = inject(Router);
  private _uiHelperService = inject(UiHelperService);
  private _isPromptOpen = false;

  isEnabled$: Observable<boolean> =
    this._dataInitStateService.isAllDataLoadedInitially$.pipe(
      concatMap(() =>
        combineLatest([
          this._globalConfigService.misc$,
          this._globalConfigService.appFeatures$,
        ]),
      ),
      map(
        ([misc, appFeatures]) =>
          appFeatures.isFinishDayEnabled && misc.isConfirmBeforeExitWithoutFinishDay,
      ),
      distinctUntilChanged(),
    );

  scheduleUnscheduleFinishDayBeforeClose$ =
    IS_ELECTRON &&
    createEffect(
      () =>
        this.isEnabled$.pipe(
          tap((isEnabled) =>
            isEnabled
              ? this._execBeforeCloseService.schedule(EXEC_BEFORE_CLOSE_ID)
              : this._execBeforeCloseService.unschedule(EXEC_BEFORE_CLOSE_ID),
          ),
        ),
      { dispatch: false },
    );

  warnToFinishDayBeforeClose$ =
    IS_ELECTRON &&
    createEffect(
      () =>
        this.isEnabled$.pipe(
          switchMap((isEnabled) =>
            isEnabled
              ? this._warnOnRequest$(this._execBeforeCloseService.onBeforeClose$)
              : EMPTY,
          ),
        ),
      { dispatch: false },
    );

  /**
   * Prompts for each quit request carrying this hold's id. Kept out of the
   * Electron-only effect above so specs can drive it.
   */
  _warnOnRequest$(requests$: Observable<BeforeCloseRequest>): Observable<void> {
    const pending = new Set<string>();
    return requests$.pipe(
      filter(({ ids }) => ids.includes(EXEC_BEFORE_CLOSE_ID)),
      tap(() => {
        if (this._isPromptOpen) this._uiHelperService.focusApp();
      }),
      filter(({ attemptId }) => !pending.has(attemptId)),
      tap(({ attemptId }) => pending.add(attemptId)),
      // Keep the identity across the selector reads AND the async dialog. A new
      // attempt queues behind an old prompt instead of borrowing its answer.
      concatMap(async ({ attemptId }) => {
        try {
          const workContext = await firstValueFrom(
            this._workContextService.mainWorkContext$,
          );
          const tasks = await firstValueFrom(
            this._taskService.getByIdsLive$(workContext.taskIds),
          );
          await this._handleCloseDecision(tasks, attemptId);
        } catch {
          // Don't let a dialog/router failure trap this attempt in close-pending state.
          this._execBeforeCloseService.setDone(EXEC_BEFORE_CLOSE_ID, attemptId);
        } finally {
          pending.delete(attemptId);
        }
      }),
    );
  }

  async _handleCloseDecision(todayMainTasks: Task[], attemptId: string): Promise<void> {
    // Finish Day archives every done task, won't-do ones too.
    const doneCount = todayMainTasks.filter((t) => t.isDone).length;
    if (doneCount === 0) {
      this._execBeforeCloseService.setDone(EXEC_BEFORE_CLOSE_ID, attemptId);
      return;
    }

    // Quitting from the tray can leave the window hidden, and the prompt must
    // be seen for the quit to go on.
    this._uiHelperService.focusApp();
    // A repeated Quit while the prompt is open only brings it to the front.
    if (this._isPromptOpen) {
      return;
    }
    this._isPromptOpen = true;
    let choice: FinishDayBeforeCloseChoice;
    try {
      choice = await this._showDialog(doneCount);
    } finally {
      this._isPromptOpen = false;
    }
    if (choice === 'quit') {
      this._execBeforeCloseService.setDone(EXEC_BEFORE_CLOSE_ID, attemptId);
    } else if (choice === 'finish-day') {
      // There is no top-level `/daily-summary` route — the daily summary only
      // exists under the active work context (tag/project). `/active/...` is
      // resolved by ActiveWorkContextGuard to the current context, same as the
      // in-app Finish Day button. A bare `/daily-summary` falls through to the
      // `**` wildcard and redirects to the start page, so the summary never
      // opens (issue #8449).
      this._router.navigateByUrl('/active/daily-summary');
    }
  }

  async _showDialog(doneTaskCount: number): Promise<FinishDayBeforeCloseChoice> {
    const dialogRef = this._matDialog.open<
      DialogFinishDayBeforeCloseComponent,
      FinishDayBeforeCloseDialogData,
      FinishDayBeforeCloseChoice
    >(DialogFinishDayBeforeCloseComponent, {
      data: { doneTaskCount },
      autoFocus: true,
      restoreFocus: true,
    });
    const result = await firstValueFrom(dialogRef.afterClosed());
    return result ?? 'cancel';
  }
}

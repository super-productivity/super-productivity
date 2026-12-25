import { inject, Injectable } from '@angular/core';
import { createEffect, ofType } from '@ngrx/effects';
import { Store } from '@ngrx/store';
import { tap, withLatestFrom } from 'rxjs/operators';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { SimpleCounterService } from '../../simple-counter/simple-counter.service';
import { setCurrentTask } from '../../tasks/store/task.actions';
import { FocusModeStorageService } from '../focus-mode-storage.service';
import * as actions from './focus-mode.actions';
import * as selectors from './focus-mode.selectors';

@Injectable()
export class FocusModeSimpleCounterEffects {
  private _actions = inject(LOCAL_ACTIONS);
  private _store = inject(Store);
  private _simpleCounterService = inject(SimpleCounterService);
  private _storageService = inject(FocusModeStorageService);

  persistSelectedSimpleCounter$ = createEffect(
    () =>
      this._actions.pipe(
        ofType(actions.selectFocusSimpleCounter),
        tap(({ simpleCounterId }) =>
          this._storageService.setSelectedSimpleCounterId(simpleCounterId),
        ),
      ),
    { dispatch: false },
  );

  syncSimpleCounterToSession$ = createEffect(
    () =>
      this._actions.pipe(
        ofType(
          actions.startFocusSession,
          actions.unPauseFocusSession,
          actions.restoreFocusSession,
          actions.restoreFocusSessionFromNative,
          actions.selectFocusSimpleCounter,
        ),
        withLatestFrom(
          this._store.select(selectors.selectSelectedSimpleCounterId),
          this._store.select(selectors.selectTimer),
        ),
        tap(([action, simpleCounterId, timer]) => {
          if (!simpleCounterId) {
            return;
          }

          if (
            (action.type === actions.restoreFocusSession.type ||
              action.type === actions.restoreFocusSessionFromNative.type) &&
            timer.isRunning &&
            timer.duration > 0 &&
            timer.startedAt !== null &&
            Date.now() - timer.startedAt >= timer.duration
          ) {
            this._simpleCounterService.setCounterOff(simpleCounterId);
            return;
          }

          if (action.type === actions.startFocusSession.type && action.taskId) {
            this._simpleCounterService.setCounterOff(simpleCounterId);
            this._store.dispatch(
              actions.selectFocusSimpleCounter({ simpleCounterId: null }),
            );
            return;
          }

          if (timer.purpose === 'work' && timer.isRunning) {
            this._simpleCounterService.setCounterOn(simpleCounterId);
          } else {
            this._simpleCounterService.setCounterOff(simpleCounterId);
          }
        }),
      ),
    { dispatch: false },
  );

  stopSimpleCounterWithSession$ = createEffect(
    () =>
      this._actions.pipe(
        ofType(
          actions.pauseFocusSession,
          actions.startBreak,
          actions.completeFocusSession,
          actions.skipBreak,
          actions.completeBreak,
          actions.cancelFocusSession,
          actions.endFlowtimeSession,
          actions.selectFocusTask,
        ),
        withLatestFrom(this._store.select(selectors.selectSelectedSimpleCounterId)),
        tap(([, simpleCounterId]) => {
          if (simpleCounterId) {
            this._simpleCounterService.setCounterOff(simpleCounterId);
          }
        }),
      ),
    { dispatch: false },
  );

  stopSimpleCounterWhenTaskStarts$ = createEffect(
    () =>
      this._actions.pipe(
        ofType(setCurrentTask),
        withLatestFrom(this._store.select(selectors.selectSelectedSimpleCounterId)),
        tap(([, simpleCounterId]) => {
          if (simpleCounterId) {
            this._simpleCounterService.setCounterOff(simpleCounterId);
            this._store.dispatch(
              actions.selectFocusSimpleCounter({ simpleCounterId: null }),
            );
          }
        }),
      ),
    { dispatch: false },
  );
}

import { inject, Injectable } from '@angular/core';
import { createEffect } from '@ngrx/effects';
import { filter, mergeMap } from 'rxjs/operators';
import { SnackService } from '../core/snack/snack.service';
import { isPersistentAction } from '../op-log/core/persistent-action.interface';
import { ImmediateUploadService } from '../op-log/sync/immediate-upload.service';
import { SuperSyncStatusService } from '../op-log/sync/super-sync-status.service';
import { T } from '../t.const';
import { LOCAL_ACTIONS } from '../util/local-actions.token';
import { FieldSyncEngineService } from './field-sync-engine.service';

/** Sends what was done here soon after it is on disk. */
@Injectable()
export class FieldSyncEffects {
  private readonly _actions$ = inject(LOCAL_ACTIONS);
  private readonly _engine = inject(FieldSyncEngineService);
  private readonly _status = inject(SuperSyncStatusService);
  private readonly _snack = inject(SnackService);
  private readonly _upload = inject(ImmediateUploadService);

  sendSoon$ = createEffect(
    () =>
      this._actions$.pipe(
        filter(isPersistentAction),
        mergeMap(async () => {
          try {
            await this._engine.flush();
          } catch (e) {
            // The next change tries again. Closing the app before would lose this one.
            this._snack.open({
              type: 'ERROR',
              msg:
                (e as Error)?.name === 'QuotaExceededError'
                  ? T.F.SYNC.S.DEVICE_STORAGE_FULL
                  : T.F.SYNC.S.PERSIST_FAILED,
              config: { duration: 0 },
            });
            return;
          }
          this._status.updatePendingOpsStatus(this._engine.hasUnsent);
          this._upload.trigger();
        }),
      ),
    { dispatch: false },
  );
}

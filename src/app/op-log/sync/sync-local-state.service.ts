import { inject, Injectable } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { OpLog } from '../../core/log';
import { FieldSyncEngineService } from '../../field-sync/field-sync-engine.service';
import { T } from '../../t.const';
import { alertDialog, confirmDialog } from '../../util/native-dialogs';
import { StateSnapshotService } from '../backup/state-snapshot.service';
import { hasAnyUserData } from '../validation/has-meaningful-state-data.util';

/** What this device has, asked before one side replaces the other. */
@Injectable({ providedIn: 'root' })
export class SyncLocalStateService {
  private readonly _engine = inject(FieldSyncEngineService);
  private readonly _snapshot = inject(StateSnapshotService);
  private readonly _translate = inject(TranslateService);

  /** Anything a person made, in the archive too (#9932). */
  async hasMeaningfulStoreData(ignoreTaskIds?: ReadonlySet<string>): Promise<boolean> {
    return hasAnyUserData(await this._snapshot.getStateSnapshotAsync(), ignoreTaskIds);
  }

  /** Such a device must not replace what the server has (#9256). */
  async hasNothingWorthUploading(): Promise<boolean> {
    return (
      !this._engine.hasSynced &&
      !(await this.hasMeaningfulStoreData(this._engine.exampleTaskIds))
    );
  }

  warnNothingWorthUploading(
    messageKey: string = T.F.SYNC.D_NOTHING_TO_UPLOAD.MESSAGE,
  ): void {
    OpLog.warn('SyncLocalStateService: refused to replace the server with nothing');
    alertDialog(
      this._translate.instant(T.F.SYNC.D_NOTHING_TO_UPLOAD.TITLE) +
        '\n\n' +
        this._translate.instant(messageKey),
    );
  }

  /** Asks again if the server has something that this device can't read (#9256). */
  confirmOverwriteOfUndecryptableRemoteOps(): boolean {
    const count = this._engine.unreadableCount;
    return (
      !count ||
      confirmDialog(
        this._translate.instant(T.F.SYNC.D_UNDECRYPTABLE_REMOTE.TITLE) +
          '\n\n' +
          this._translate.instant(T.F.SYNC.D_UNDECRYPTABLE_REMOTE.MESSAGE, { count }),
      )
    );
  }
}

import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MatDialog,
} from '@angular/material/dialog';
import { T } from '../../../t.const';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { SyncConfigService } from '../sync-config.service';
import { EncryptionPasswordChangeService } from '../encryption-password-change.service';
import { SnackService } from '../../../core/snack/snack.service';
import { DialogConfirmComponent } from '../../../ui/dialog-confirm/dialog-confirm.component';
import { SyncProviderManager } from '../../../op-log/sync-providers/provider-manager.service';
import { SyncProviderId } from '../../../op-log/sync-providers/provider.const';
import { SyncLog } from '../../../core/log';
import { SyncLocalStateService } from '../../../op-log/sync/sync-local-state.service';

export interface EnterEncryptionPasswordResult {
  password?: string;
  forceOverwrite?: boolean;
}

@Component({
  selector: 'dialog-enter-encryption-password',
  templateUrl: './dialog-enter-encryption-password.component.html',
  styleUrls: ['./dialog-enter-encryption-password.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatFormField,
    MatLabel,
    MatInput,
    FormsModule,
    MatDialogActions,
    MatButton,
    MatIcon,
    TranslatePipe,
  ],
})
export class DialogEnterEncryptionPasswordComponent {
  private _syncConfigService = inject(SyncConfigService);
  private _encryptionPasswordChangeService = inject(EncryptionPasswordChangeService);
  private _snackService = inject(SnackService);
  private _matDialog = inject(MatDialog);
  private _providerManager = inject(SyncProviderManager);
  private _syncLocalStateService = inject(SyncLocalStateService);
  private _matDialogRef =
    inject<
      MatDialogRef<DialogEnterEncryptionPasswordComponent, EnterEncryptionPasswordResult>
    >(MatDialogRef);

  T: typeof T = T;
  passwordVal: string = '';
  isLoading = signal(false);
  isSuperSync = signal(false);

  constructor() {
    this.isSuperSync.set(
      this._providerManager.getActiveProvider()?.id === SyncProviderId.SuperSync,
    );
  }

  async saveAndSync(): Promise<void> {
    if (!this.passwordVal || this.isLoading()) {
      return;
    }
    this.isLoading.set(true);
    try {
      await this._syncConfigService.updateEncryptionPassword(this.passwordVal);
      const pw = this.passwordVal;
      this.passwordVal = '';
      this._matDialogRef.close({ password: pw });
    } catch (error) {
      SyncLog.err('Failed to save encryption password', error);
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SYNC.S.PERSIST_FAILED,
      });
    } finally {
      this.isLoading.set(false);
    }
  }

  async forceOverwrite(): Promise<void> {
    if (!this.passwordVal || this.isLoading()) {
      return;
    }

    // Hold the loading flag across the WHOLE flow, not just the first await:
    // the guard, the confirm and the password change all await, and the button
    // is only disabled while isLoading(), so releasing it early would let a
    // second click open a second confirm — i.e. two clean slates.
    this.isLoading.set(true);
    try {
      // #9256: same trap as the Decryption Failed dialog — "Use Local Data"
      // runs a clean slate, which makes the server DELETE its operations. A
      // device that has never synced and holds nothing has nothing to replace
      // them with, and this dialog is one button from where a user stuck on a
      // failed decrypt is told to try an older password.
      if (await this._syncLocalStateService.hasNothingWorthUploading()) {
        this._syncLocalStateService.warnNothingWorthUploading();
        return;
      }
      if (!this._syncLocalStateService.confirmOverwriteOfUndecryptableRemoteOps()) {
        return;
      }

      const confirmed = await firstValueFrom(
        this._matDialog
          .open(DialogConfirmComponent, {
            data: {
              title: T.F.SYNC.D_ENTER_PASSWORD.FORCE_OVERWRITE_TITLE,
              message: T.F.SYNC.D_ENTER_PASSWORD.FORCE_OVERWRITE_CONFIRM,
              okTxt: T.F.SYNC.D_ENTER_PASSWORD.BTN_FORCE_OVERWRITE,
            },
          })
          .afterClosed(),
      );

      if (!confirmed) {
        return;
      }

      await this._encryptionPasswordChangeService.changePassword(this.passwordVal, {
        allowUnsyncedOps: true,
        skipSync: true,
      });
      this._matDialogRef.close({ forceOverwrite: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SYNC.S.OVERWRITE_SERVER_FAILED,
        translateParams: { message },
      });
    } finally {
      this.isLoading.set(false);
    }
  }

  cancel(): void {
    if (this.isLoading()) {
      return;
    }
    this._matDialogRef.close({});
  }
}

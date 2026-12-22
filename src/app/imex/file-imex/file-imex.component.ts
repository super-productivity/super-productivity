import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  viewChild,
  OnInit,
} from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { SnackService } from '../../core/snack/snack.service';
import { download } from '../../util/download';
import {
  BACKUP_FILENAME_PREFIX,
  BACKUP_FILENAME_PREFIX_ANONYMIZED,
  getBackupTimestamp,
} from '../../../../electron/shared-with-frontend/get-backup-timestamp';
import { DialogImportFromUrlComponent } from '../dialog-import-from-url/dialog-import-from-url.component';
import { T } from '../../t.const';
import { TODAY_TAG } from '../../features/tag/tag.const';
import { ActivatedRoute, Router } from '@angular/router';
import { privacyExport } from './privacy-export';
import { MatIcon } from '@angular/material/icon';
import { MatButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe } from '@ngx-translate/core';
import { AppDataComplete } from '../../op-log/model/model-config';
import { BackupService } from '../../op-log/backup/backup.service';
import { LocalDraftService } from '../../core/draft/local-draft.service';
import { IS_NATIVE_PLATFORM } from '../../util/is-native-platform';
import { ImportEncryptionHandlerService } from '../sync/import-encryption-handler.service';
import { first } from 'rxjs/operators';
import { firstValueFrom } from 'rxjs';
import {
  DialogImportEncryptionWarningComponent,
  ImportEncryptionWarningData,
  ImportEncryptionWarningResult,
} from '../sync/dialog-import-encryption-warning/dialog-import-encryption-warning.component';
import {
  ConfirmUrlImportDialogComponent,
  DialogConfirmUrlImportData,
} from '../dialog-confirm-url-import/dialog-confirm-url-import.component';
import { Log } from '../../core/log';
import { DialogArchiveCompressionComponent } from '../../features/archive/dialog-archive-compression/dialog-archive-compression.component';
import { DialogBackupsListComponent } from '../local-backup/dialog-backups-list/dialog-backups-list.component';
import { DialogConfirmComponent } from '../../ui/dialog-confirm/dialog-confirm.component';
import { BackupRepairFailedError } from '../../op-log/core/errors/sync-errors';
import { alertDialog } from '../../util/native-dialogs';
import { PluginService } from '../../plugins/plugin.service';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../util/dialog-auto-focus';

const TODOIST_IMPORT_PLUGIN_ID = 'todoist-import';
const TICKTICK_IMPORT_PLUGIN_ID = 'ticktick-import';
const MS_TODO_IMPORT_PLUGIN_ID = 'ms-todo-import';

@Component({
  selector: 'file-imex',
  templateUrl: './file-imex.component.html',
  styleUrls: ['./file-imex.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, MatButton, MatTooltip, TranslatePipe],
})
export class FileImexComponent implements OnInit {
  private _snackService = inject(SnackService);
  private _router = inject(Router);
  private _backupService = inject(BackupService);
  private _localDraftService = inject(LocalDraftService);
  private _activatedRoute = inject(ActivatedRoute);
  private _matDialog = inject(MatDialog);
  private _http = inject(HttpClient);
  private _importEncryptionHandler = inject(ImportEncryptionHandlerService);
  private _pluginService = inject(PluginService);

  readonly fileInputRef = viewChild<ElementRef>('fileInput');
  T: typeof T = T;
  readonly IS_NATIVE_PLATFORM = IS_NATIVE_PLATFORM;

  ngOnInit(): void {
    this._activatedRoute.queryParams.pipe(first()).subscribe((params) => {
      const importUrlParam = params['importFromUrl'];
      if (importUrlParam) {
        // Clear the parameter from the URL immediately
        this._router.navigate([], {
          relativeTo: this._activatedRoute,
          queryParams: { importFromUrl: null },
          queryParamsHandling: 'merge',
          replaceUrl: true,
        });

        let decodedUrl: string;
        try {
          decodedUrl = decodeURIComponent(importUrlParam);
        } catch (e) {
          Log.err('Error decoding importFromUrl parameter:', e);
          this._snackService.open({
            type: 'ERROR',
            msg: T.FILE_IMEX.S_IMPORT_FROM_URL_ERR_DECODE,
          });
          return;
        }

        this._matDialog
          .open<ConfirmUrlImportDialogComponent, DialogConfirmUrlImportData, boolean>(
            ConfirmUrlImportDialogComponent,
            {
              data: { domain: new URL(decodedUrl).hostname },
            },
          )
          .afterClosed()
          .subscribe(async (confirmed) => {
            if (confirmed) {
              await this.importFromUrlHandler(decodedUrl);
            }
          });
      }
    });
  }

  // NOTE: after promise done the file is NOT yet read
  async handleFileInput(ev: Event): Promise<void> {
    const files = (ev.target as HTMLInputElement).files;
    const file = files?.item(0);

    if (!file) {
      // No file selected or selection cancelled
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      const textData = reader.result as string;
      await this._processAndImportData(textData);

      const fileInputRef = this.fileInputRef();
      if (!fileInputRef) {
        throw new Error('No file input Ref element');
      }

      // clear input
      fileInputRef.nativeElement.value = '';
      fileInputRef.nativeElement.type = 'text';
      fileInputRef.nativeElement.type = 'file';
    };
    reader.readAsText(file);
  }

  async importFromUrlHandler(url: string): Promise<void> {
    if (!url) {
      this._snackService.open({ type: 'ERROR', msg: T.FILE_IMEX.S_ERR_INVALID_URL });
      return;
    }

    try {
      const textData = await this._http
        .get(url, {
          headers: {
            Accept: 'application/json',
          },
          responseType: 'text',
        })
        .toPromise();

      await this._processAndImportData(textData);
    } catch (error) {
      // Handle network errors and HTTP errors
      Log.err('Network error or HTTP error fetching from URL:', error);
      this._snackService.open({ type: 'ERROR', msg: T.FILE_IMEX.S_ERR_NETWORK });
    }
  }

  openUrlImportDialog(): void {
    this._matDialog
      .open(DialogImportFromUrlComponent, {
        autoFocus: DIALOG_AUTO_FOCUS_TYPING,
        width: '500px', // Or any other appropriate width
      })
      .afterClosed()
      .subscribe(async (url: string | undefined) => {
        if (url) {
          await this.importFromUrlHandler(url);
        }
      });
  }

  private async _processAndImportData(dataString: string): Promise<void> {
    let data: AppDataComplete | undefined;
    let oldData: unknown; // For V1 legacy data format check

    try {
      data = oldData = JSON.parse(dataString);
    } catch (e) {
      this._snackService.open({ type: 'ERROR', msg: T.FILE_IMEX.S_ERR_INVALID_DATA });
      return; // Exit if JSON parsing fails
    }

    if (!data || !oldData) {
      this._snackService.open({ type: 'ERROR', msg: T.FILE_IMEX.S_ERR_INVALID_DATA });
      return; // Exit if data is falsy
    }

    // V1 data check (as in original handleFileInput)
    // TODO: consider if this check is still relevant or can be removed/updated
    const v1Data = oldData as { config?: unknown; tasks?: unknown };
    if (v1Data.config && Array.isArray(v1Data.tasks)) {
      alertDialog('V1 Data. Migration not supported any more.');
      // Potentially also use snackService here or log an error.
      // For now, keeping alert as per original logic.
      return;
    }

    try {
      // Check if encryption state will change BEFORE importing
      const encryptionCheck =
        await this._importEncryptionHandler.checkEncryptionStateChange(
          data as AppDataComplete,
        );

      // If encryption state will change, warn the user first
      if (encryptionCheck.willChange) {
        const dialogRef = this._matDialog.open<
          DialogImportEncryptionWarningComponent,
          ImportEncryptionWarningData,
          ImportEncryptionWarningResult
        >(DialogImportEncryptionWarningComponent, {
          disableClose: true,
          data: {
            currentEncryptionEnabled: encryptionCheck.currentEnabled,
            importedEncryptionEnabled: encryptionCheck.importedEnabled,
          },
        });

        const result = await firstValueFrom(dialogRef.afterClosed());
        if (!result?.confirmed) {
          // User cancelled - don't import
          Log.normal('Import cancelled by user due to encryption state change warning');
          return;
        }
      }

      // Import first, then navigate (no page reload, state updates inline)
      // isForceConflict=true only gates page reload; fresh clock is always generated
      await this._backupService.importCompleteBackup(
        data as AppDataComplete,
        false,
        true,
        true,
      );

      // The notes were just replaced wholesale, so every draft's
      // baseContent refers to content that no longer exists.
      this._localDraftService.deleteAllDrafts();

      // Handle encryption state change if needed (e.g., import has different encryption settings)
      // This ensures server data is wiped and fresh snapshot is uploaded with correct encryption
      const encryptionResult =
        await this._importEncryptionHandler.handleImportEncryptionIfNeeded(
          data as AppDataComplete,
        );
      if (encryptionResult?.error) {
        Log.warn('Import encryption handling had an issue:', encryptionResult.error);
        // Don't fail the import, just warn - the next sync will handle it
      }

      await this._router.navigate([`tag/${TODAY_TAG.id}/tasks`]);
    } catch (e) {
      Log.err('Import process failed', e);

      if (e instanceof BackupRepairFailedError) {
        this._snackService.open({
          type: 'ERROR',
          msg: T.FILE_IMEX.S_ERR_IMPORT_UNREPAIRABLE,
        });
      } else {
        this._snackService.open({
          type: 'ERROR',
          msg: T.FILE_IMEX.S_ERR_IMPORT_FAILED,
        });
      }
    }
  }

  async downloadBackup(): Promise<void> {
    const data = await this._backupService.loadCompleteBackup(true);
    const fileName = `${BACKUP_FILENAME_PREFIX}_${getBackupTimestamp()}.json`;
    const result = await download(fileName, JSON.stringify(data));
    if ((IS_NATIVE_PLATFORM && !result.wasCanceled) || result.isSnap) {
      this._snackService.open({
        type: 'SUCCESS',
        msg: result.path
          ? `Backup saved to: ${result.path}`
          : T.FILE_IMEX.S_BACKUP_DOWNLOADED,
      });
    }
  }

  async privacyAppDataDownload(): Promise<void> {
    const data = await this._backupService.loadCompleteBackup(true);
    const fileName = `${BACKUP_FILENAME_PREFIX_ANONYMIZED}_${getBackupTimestamp()}.json`;
    const result = await download(fileName, privacyExport(data));
    if ((IS_NATIVE_PLATFORM && !result.wasCanceled) || result.isSnap) {
      this._snackService.open({
        type: 'SUCCESS',
        msg: result.path
          ? `Backup saved to: ${result.path}`
          : T.FILE_IMEX.S_BACKUP_DOWNLOADED,
      });
    }
  }

  openArchiveCompression(): void {
    this._matDialog.open(DialogArchiveCompressionComponent, {
      width: '500px',
      maxWidth: '90vw',
    });
  }

  /** Lives here so every platform (incl. web, which has no automatic backups) can reach the recovery ring. */
  openBackupsList(): void {
    this._matDialog.open(DialogBackupsListComponent, { restoreFocus: true });
  }

  openTodoistImport(): Promise<void> {
    return this._openImportPlugin(
      TODOIST_IMPORT_PLUGIN_ID,
      T.FILE_IMEX.S_ERR_TODOIST_IMPORT_OPEN,
    );
  }

  openTickTickImport(): Promise<void> {
    return this._openImportPlugin(
      TICKTICK_IMPORT_PLUGIN_ID,
      T.FILE_IMEX.S_ERR_TICKTICK_IMPORT_OPEN,
    );
  }

  async openMsTodoImport(): Promise<void> {
    // Microsoft rejects sign-in token requests from the native WebViews (#9546)
    if (this.IS_NATIVE_PLATFORM) {
      this._matDialog.open(DialogConfirmComponent, {
        restoreFocus: true,
        data: {
          title: T.FILE_IMEX.IMPORT_FROM_MS_TODO,
          message: T.FILE_IMEX.MS_TODO_NOT_ON_MOBILE,
          hideCancelButton: true,
        },
      });
      return;
    }
    await this._openImportPlugin(
      MS_TODO_IMPORT_PLUGIN_ID,
      T.FILE_IMEX.S_ERR_MS_TODO_IMPORT_OPEN,
    );
  }

  private async _openImportPlugin(pluginId: string, errorMsg: string): Promise<void> {
    try {
      if (!this._pluginService.isInitialized()) {
        await this._pluginService.initializePlugins();
      }
      // In-memory activation only (not persisted): the importer is a one-time
      // tool and should be dormant again after a restart.
      const instance = await this._pluginService.activatePlugin(pluginId, true);
      if (!instance) {
        throw new Error('Plugin activation returned no instance');
      }
      await this._router.navigate(['/plugins', pluginId, 'index']);
    } catch (e) {
      Log.err('Failed to open importer', { pluginId }, e);
      this._snackService.open({ type: 'ERROR', msg: errorMsg });
    }
  }
}

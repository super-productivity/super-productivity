import { inject, Injectable, Injector } from '@angular/core';
import {
  FileSyncTargetChangedError,
  RemoteFileNotFoundAPIError,
} from '../op-log/core/errors/sync-errors';
import { FILE_BASED_SYNC_CONSTANTS } from '../op-log/sync-providers/file-based/file-based-sync.types';
import { EncryptAndCompressCfg } from '../op-log/core/types/sync.types';
import { FileBasedSyncAdapterService } from '../op-log/sync-providers/file-based/file-based-sync-adapter.service';
import { SyncProviderId } from '../op-log/sync-providers/provider.const';
import {
  FileSyncProvider,
  OperationSyncCapable,
  SnapshotUploadResponse,
} from '../op-log/sync-providers/provider.interface';
import { lazyInject } from '../util/lazy-inject';
import { Answer, Question } from './core/kernel';
import { FieldSyncEngineService } from './field-sync-engine.service';
import { FieldFiles } from './field-sync-files';
import { FieldSyncOpLogSyncService } from './field-sync-op-log-sync.service';
import { putStopSigns } from './field-sync-stop-sign';

export type FieldSyncFileProvider = OperationSyncCapable<'fileSnapshotOps'> & {
  askFiles(question: Question): Promise<Answer>;
  /** After a sync that went through. */
  noteSynced(): Promise<void>;
  /** Old versions stop here from now on, see `field-sync-stop-sign.ts`. */
  stopOldVersions(): Promise<string[]>;
};
export const isFieldSyncFiles = (provider: object): provider is FieldSyncFileProvider =>
  'askFiles' in provider;

/** Set while the folder or the account is another one than at the last sync. */
const MOVED_KEY = 'SUP_FIELD_SYNC_MOVED';
/** Set once this device has put up the signs for old versions. */
const SIGNED_KEY = 'SUP_FIELD_SYNC_SIGNED';

/**
 * Stands in for today's file sync in the trial build. It takes the app's own providers and
 * never opens the files of today's sync.
 */
@Injectable({ providedIn: 'root' })
export class FieldSyncFileAdapterService extends FileBasedSyncAdapterService {
  private readonly _engine = lazyInject(inject(Injector), FieldSyncEngineService);
  private readonly _sync = lazyInject(inject(Injector), FieldSyncOpLogSyncService);
  private _target = 0;

  override createAdapter(
    provider: FileSyncProvider<SyncProviderId>,
    { isEncrypt }: EncryptAndCompressCfg,
    key: string | undefined,
  ): FieldSyncFileProvider {
    const target = this._onlyThisTarget(provider);
    const files = new FieldFiles({
      provider: target,
      isEncrypt,
      key,
      allRows: () => this._engine().allRows(),
    });
    const unused = async (): Promise<never> => {
      throw new Error('Field sync knows no operations');
    };
    const adapter: FieldSyncFileProvider = {
      supportsOperationSync: true,
      providerMode: 'fileSnapshotOps',
      askFiles: async (question) => {
        // This device has never met these files.
        if (question.life === undefined) await this._refuseRealData(provider);
        return files.ask(question);
      },
      noteSynced: async () => {
        localStorage.removeItem(MOVED_KEY);
        // An old app may have finished an upload after the sign was put up.
        if (localStorage.getItem(SIGNED_KEY)) await adapter.stopOldVersions();
      },
      stopOldVersions: () => {
        localStorage.setItem(SIGNED_KEY, '1');
        return putStopSigns(target, isEncrypt, key);
      },
      isOtherAccount: async () => !!localStorage.getItem(MOVED_KEY),
      // The dialogs for encryption call this: the state is written again in another way.
      uploadSnapshot: async (): Promise<SnapshotUploadResponse> => {
        await this._sync().replaceFiles(adapter);
        return { accepted: true };
      },
      deleteAllData: async () => {
        await files.deleteAll();
        return { success: true };
      },
      uploadOps: unused,
      downloadOps: unused,
      getLastServerSeq: async () => 0,
      setLastServerSeq: async () => undefined,
      assertStorageAnswers: async () => provider.assertStorageAnswers?.(),
      isEncryptionEnabled: async () => isEncrypt,
      isEncryptionKeyMissing: async () => isEncrypt && !key,
    } as FieldSyncFileProvider;
    return adapter;
  }

  /**
   * The trial is for test accounts. Dropbox and OneDrive have one folder per account for the
   * app, so the real app's data would lie beside. Only asks whether its file is there.
   */
  private async _refuseRealData(
    provider: FileSyncProvider<SyncProviderId>,
  ): Promise<void> {
    if (!/^(Dropbox|OneDrive)$/.test(provider.id)) return;
    try {
      await provider.getFileRev(FILE_BASED_SYNC_CONSTANTS.SYNC_FILE, null);
    } catch (e) {
      if (e instanceof RemoteFileNotFoundAPIError) return;
      throw e;
    }
    throw new Error('This account has data of the real app. Use a test account');
  }

  override invalidateAllTargets(): void {
    this._target++;
    localStorage.setItem(MOVED_KEY, '1');
  }

  /**
   * A provider reads its settings for every request. If somebody picks another folder in the
   * middle of a sync, the rows of this one must not be written there.
   */
  private _onlyThisTarget(
    provider: FileSyncProvider<SyncProviderId>,
  ): FileSyncProvider<SyncProviderId> {
    const target = this._target;
    const guarded =
      (method: 'uploadFile' | 'removeFile' | 'downloadFile' | 'getFileRev') =>
      async (...args: unknown[]): Promise<unknown> => {
        if (this._target !== target)
          throw new FileSyncTargetChangedError(target, this._target);
        const result = await (
          provider[method] as (...a: unknown[]) => Promise<unknown>
        ).apply(provider, args);
        if (this._target !== target)
          throw new FileSyncTargetChangedError(target, this._target);
        return result;
      };
    return {
      id: provider.id,
      uploadFile: guarded('uploadFile'),
      removeFile: guarded('removeFile'),
      downloadFile: guarded('downloadFile'),
      getFileRev: guarded('getFileRev'),
      ...(provider.assertStorageAnswers
        ? { assertStorageAnswers: () => provider.assertStorageAnswers!() }
        : {}),
    } as FileSyncProvider<SyncProviderId>;
  }
}

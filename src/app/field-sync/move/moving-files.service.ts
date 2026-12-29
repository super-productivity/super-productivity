import { Injectable } from '@angular/core';
import { md5 } from 'hash-wasm';
import { RemoteFileNotFoundAPIError } from '../../op-log/core/errors/sync-errors';
import { EncryptAndCompressCfg } from '../../op-log/core/types/sync.types';
import { FileBasedSyncAdapterService } from '../../op-log/sync-providers/file-based/file-based-sync-adapter.service';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';
import {
  FileSyncProvider,
  OperationSyncCapable,
} from '../../op-log/sync-providers/provider.interface';
import {
  Answer,
  Clock,
  LocalStore,
  Question,
  read,
  Row,
  syncSteps,
} from '../core/kernel';
import { FieldSyncFileAdapterService } from '../field-sync-file-adapter.service';
import { FieldFiles, MAIN_FILE } from '../field-sync-files';

/** What both engines can do with a folder that moves, beside their own sync. */
export interface MovingFiles {
  /** The new files, for a device that is not on the new sync itself. */
  openNew(allRows: () => ReadonlyMap<string, Row>): FieldFiles;
  /** Whether this folder has moved, and not gone back. */
  hasNew(): Promise<boolean>;
  /** Changes when anybody writes the old files. They are only read. */
  hashOfOld(): Promise<string>;
}
export const movingFilesOf = (provider: object): MovingFiles | undefined =>
  'openNew' in provider ? (provider as unknown as MovingFiles) : undefined;

/** In a folder: where the old files were when it moved, and whether it has gone back. */
export const MOVE_ROW = 'app:moved';
/** Before anything is written: nobody would read it any more. */
export class FolderWentBackError extends Error {}
const hasGoneBack = (row: Row | undefined): boolean => !!row && !!read(row, 'back');

/** The main files of today's sync: one for v2, the other for v3. */
const OLD_FILES = ['sync-data.json', 'sync-ops.json'];

const movingFiles = (
  provider: FileSyncProvider<SyncProviderId>,
  { isEncrypt }: EncryptAndCompressCfg,
  key: string | undefined,
): MovingFiles => {
  const readFile = async (name: string): Promise<string> => {
    try {
      return (await provider.downloadFile(name)).dataStr;
    } catch (e) {
      if (!(e instanceof RemoteFileNotFoundAPIError)) throw e;
      return '';
    }
  };
  const openNew: MovingFiles['openNew'] = (allRows) =>
    new FieldFiles({ provider, isEncrypt, key, allRows: async () => allRows() });
  return {
    openNew,
    hasNew: async () => {
      if (!(await readFile(MAIN_FILE))) return false;
      const store = new LocalStore(new Clock('', () => 0));
      const files = openNew(() => store.rows);
      const steps = syncSteps(store, { isPullOnly: true });
      for (let step = steps.next(); !step.done; )
        step = steps.next(await files.ask(step.value));
      return !hasGoneBack(store.rows.get(MOVE_ROW));
    },
    hashOfOld: async () => md5((await Promise.all(OLD_FILES.map(readFile))).join('\n')),
  };
};

@Injectable({ providedIn: 'root' })
export class MovingFileAdapterService extends FileBasedSyncAdapterService {
  override createAdapter(
    ...args: Parameters<FileBasedSyncAdapterService['createAdapter']>
  ): OperationSyncCapable<'fileSnapshotOps'> {
    return Object.assign(super.createAdapter(...args), movingFiles(...args));
  }
}

@Injectable({ providedIn: 'root' })
export class MovedFileAdapterService extends FieldSyncFileAdapterService {
  override createAdapter(
    ...args: Parameters<FieldSyncFileAdapterService['createAdapter']>
  ): ReturnType<FieldSyncFileAdapterService['createAdapter']> {
    const adapter = super.createAdapter(...args);
    const askFiles = async (question: Question): Promise<Answer> => {
      const answer = await adapter.askFiles(question);
      if (answer.page.some(({ id, row }) => id === MOVE_ROW && hasGoneBack(row)))
        throw new FolderWentBackError();
      return answer;
    };
    return { ...adapter, ...movingFiles(...args), askFiles };
  }

  /** Today's file lies beside the new ones wherever somebody has moved. */
  protected override async _refuseRealData(): Promise<void> {}
}

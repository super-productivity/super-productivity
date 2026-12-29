import {
  InvalidDataSPError,
  RemoteFileNotFoundAPIError,
} from '../op-log/core/errors/sync-errors';
import { EncryptAndCompressHandlerService } from '../op-log/encryption/encrypt-and-compress-handler.service';
import { FILE_BASED_SYNC_CONSTANTS as FILES } from '../op-log/sync-providers/file-based/file-based-sync.types';
import type { FileSyncProvider } from '../op-log/sync-providers/provider.interface';
import { SyncProviderId } from '../op-log/sync-providers/provider.const';
import { MAIN_FILE } from './field-sync-files';

/** Above every version that a released app can read (2 and 3). */
const SIGN_VERSION = 4;
/** Backups first: some versions restore a backup over a sign that stands before it. */
const OLD_FILES = [
  FILES.BACKUP_FILE,
  FILES.OPS_BACKUP_FILE,
  FILES.STATE_BACKUP_FILE,
  FILES.STATE_FILE,
  FILES.OPS_FILE,
  FILES.SYNC_FILE,
];
/** An app that finds nothing here would begin a new account beside the new files. */
const ALWAYS_THERE: readonly string[] = [FILES.BACKUP_FILE, FILES.SYNC_FILE];

/**
 * For the day an account moves: puts "written by a newer version" on every file of today's
 * sync, so that old apps stop, keep what they have not sent, and ask for an update. Returns
 * the names of the files that had no sign yet. Nothing in the trial calls it by itself.
 */
export const putStopSigns = async (
  provider: FileSyncProvider<SyncProviderId>,
  isEncrypt: boolean,
  key: string | undefined,
): Promise<string[]> => {
  const written: string[] = [];
  const sign = await new EncryptAndCompressHandlerService().compressAndEncrypt({
    data: { version: SIGN_VERSION, syncVersion: 1_000_000, newFormat: MAIN_FILE },
    modelVersion: SIGN_VERSION,
    isCompress: false,
    // A plain sign on an encrypted account makes old apps say: turn encryption off.
    isEncrypt,
    encryptKey: key,
  });
  for (const name of OLD_FILES) {
    let text: string | undefined = '';
    try {
      text = (await provider.downloadFile(name)).dataStr;
    } catch (e) {
      if (e instanceof RemoteFileNotFoundAPIError) text = undefined;
      else if (!(e instanceof InvalidDataSPError)) throw e;
    }
    if (text === undefined && !ALWAYS_THERE.includes(name)) continue;
    if (text && /^pf_C?E?4__/.test(text)) continue;
    await provider.uploadFile(name, sign, null, true);
    written.push(name);
  }
  return written;
};

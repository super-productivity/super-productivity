import { EncryptAndCompressHandlerService } from '../../encryption/encrypt-and-compress-handler.service';
import { FileSyncProvider } from '../provider.interface';
import { SyncProviderId } from '../provider.const';
import { RemoteFileNotFoundAPIError } from '../../core/errors/sync-errors';
import { OpLog } from '../../../core/log';
import { FILE_BASED_SYNC_CONSTANTS, FileBasedOpsFile } from './file-based-sync.types';

/**
 * Builds the immutable snapshot filename for a compaction (#9040):
 * `sync-state__<syncVersion>__<random>.json`. The random suffix (not the
 * clientId) makes two concurrent compactors target different files without
 * leaking device identity — filenames are NOT encrypted, so an opaque suffix
 * keeps device count/platform private from the remote for E2EE users. A
 * collision is astronomically unlikely and self-heals anyway: the reader
 * validates loaded content against `snapshotRef` (clock EQUAL), so a wrong
 * file fails validation and falls back to `sync-state.json`/`.bak`. `syncVersion`
 * stays in the name for legible ordering and a future prune of leaked snapshots.
 */
export const genStateFileName = (syncVersion: number): string => {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const random = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${FILE_BASED_SYNC_CONSTANTS.STATE_GEN_FILE_PREFIX}${syncVersion}__${random}.json`;
};

/**
 * Best-effort deletion of a generation-specific immutable snapshot file (#9040).
 * Non-fatal — an undeleted snapshot costs no data, but stays on the remote as it
 * was written (plaintext or under an old password included). Call sites:
 *   - after a successful compaction: reclaim the PREVIOUS generation's snapshot
 *     (keeps the steady state at ~one immutable file),
 *   - when a compaction fails to commit: reclaim the snapshot THIS compaction
 *     just wrote, which is now an orphan no committed ops file references (the
 *     concurrent-compaction case that would otherwise leak), and
 *   - after a full replacement: reclaim the snapshot the old ops file referenced.
 *
 * Residual: a failed delete, or a crash between the snapshot write and either commit
 * or this cleanup, still leaks. So does a peer's compaction during a full replacement. Upgrade path if it ever matters — an
 * opportunistic prune of `STATE_GEN_FILE_PREFIX` files with a stale syncVersion.
 * That would first need a listing capability, which the providers no longer
 * expose (the removed `listFiles` is restorable from git history).
 */
export const removeGenStateFile = async (
  provider: FileSyncProvider<SyncProviderId>,
  file: string,
): Promise<void> => {
  try {
    await provider.removeFile(file);
  } catch (e) {
    OpLog.warn('FileBasedSyncAdapter: snapshot cleanup failed (non-fatal)', e);
  }
};

// The name comes from the remote and ends up in a delete, so only the names that
// `genStateFileName` builds may pass (no paths, no other sync files).
const GEN_STATE_FILE = new RegExp(
  `^${FILE_BASED_SYNC_CONSTANTS.STATE_GEN_FILE_PREFIX}\\d+__[\\w-]+\\.json$`,
);

/**
 * Name of the immutable snapshot the remote `sync-ops.json` references, read before
 * a full replacement drops that reference (#12729). Providers cannot list files, so
 * a name lost here leaves the old snapshot on the remote for good.
 *
 * Decodes by the file's OWN protection: turning encryption on, off or changing the
 * password replaces a file that the new settings cannot read, while the provider's
 * private config still holds the old password. Only the snapshot name is used, so
 * accepting plaintext here adopts no data.
 *
 * Never throws: a replacement is also how a damaged folder is repaired. If the
 * primary is missing or unreadable, its backup normally names the same snapshot.
 */
export const readReferencedGenStateFile = async (
  provider: FileSyncProvider<SyncProviderId>,
  handler: EncryptAndCompressHandlerService,
): Promise<string | undefined> => {
  for (const path of [
    FILE_BASED_SYNC_CONSTANTS.OPS_FILE,
    FILE_BASED_SYNC_CONSTANTS.OPS_BACKUP_FILE,
  ]) {
    try {
      const { dataStr } = await provider.downloadFile(path);
      const storedKey = (await provider.privateCfg.load())?.encryptKey;
      const opsFile = await handler.decompressAndDecryptData<FileBasedOpsFile>(
        { isEncrypt: false, isCompress: false },
        storedKey,
        dataStr,
      );
      const file = opsFile.snapshotRef?.file;
      return file && GEN_STATE_FILE.test(file) ? file : undefined;
    } catch (e) {
      if (e instanceof RemoteFileNotFoundAPIError) continue;
      OpLog.warn(`FileBasedSyncAdapter: cannot read the snapshot name in ${path}`, e);
    }
  }
  return undefined;
};

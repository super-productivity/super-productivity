import { expect, type Page } from '@playwright/test';
import { countLocalFullStateOps } from './audit-error-paths-helpers';

/**
 * Mirrors OperationLogCompactionService's delete predicate as if the 7-day
 * retention window had elapsed: every synced, fully applied op at or below the
 * snapshot's lastAppliedOpSeq is deleted. The state cache and the durable
 * vector clock stay untouched — exactly what real compaction leaves behind.
 * The full-state ref index is dropped so the store rebuilds it from the
 * remaining ops on next access.
 */
export const pruneSyncedOpsLikeCompaction = (
  page: Page,
): Promise<{ deletedCount: number; deletedFullStateOpIds: string[] }> =>
  page.evaluate(async () => {
    const FULL_STATE_OP_TYPES = ['SYNC_IMPORT', 'BACKUP_IMPORT', 'REPAIR'];
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('SUP_OPS');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const tx = db.transaction(['ops', 'state_cache', 'meta'], 'readwrite');
      const snapshot = await new Promise<{ lastAppliedOpSeq?: number } | undefined>(
        (resolve, reject) => {
          const req = tx.objectStore('state_cache').get('current');
          req.onsuccess = () =>
            resolve(req.result as { lastAppliedOpSeq?: number } | undefined);
          req.onerror = () => reject(req.error);
        },
      );
      const lastAppliedOpSeq = snapshot?.lastAppliedOpSeq ?? 0;

      let deletedCount = 0;
      const deletedFullStateOpIds: string[] = [];
      await new Promise<void>((resolve, reject) => {
        const req = tx.objectStore('ops').openCursor();
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) {
            resolve();
            return;
          }
          const entry = cursor.value as {
            seq: number;
            syncedAt?: number;
            applicationStatus?: string;
            op: { id?: string; opType?: string; o?: string };
          };
          const isApplied =
            entry.applicationStatus === undefined ||
            entry.applicationStatus === 'applied';
          if (
            entry.syncedAt !== undefined &&
            isApplied &&
            entry.seq <= lastAppliedOpSeq
          ) {
            const opType = entry.op.opType ?? entry.op.o;
            if (opType && FULL_STATE_OP_TYPES.includes(opType) && entry.op.id) {
              deletedFullStateOpIds.push(entry.op.id);
            }
            deletedCount++;
            cursor.delete();
          }
          cursor.continue();
        };
      });
      await new Promise<void>((resolve, reject) => {
        const req = tx.objectStore('meta').delete('full_state_ops');
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      return { deletedCount, deletedFullStateOpIds };
    } finally {
      db.close();
    }
  });

/** Back-dates the synced ops past the retention window, then compacts for real. */
export const compactSyncedOps = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    const AGE = 8 * 24 * 60 * 60 * 1000;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('SUP_OPS');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('ops', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        const request = tx.objectStore('ops').openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          const entry = cursor.value as { syncedAt?: number; appliedAt: number };
          if (entry.syncedAt !== undefined) {
            entry.syncedAt -= AGE;
            entry.appliedAt -= AGE;
            cursor.update(entry);
          }
          cursor.continue();
        };
      });
      await (
        window as unknown as { __e2eTestHelpers: { compact: () => Promise<boolean> } }
      ).__e2eTestHelpers.compact();
    } finally {
      db.close();
    }
  });
  expect(await countLocalFullStateOps(page)).toBe(0);
};

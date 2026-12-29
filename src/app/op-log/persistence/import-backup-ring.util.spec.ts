import {
  BackupTx,
  IMPORT_BACKUP_RING_SIZE,
  ImportBackupReason,
  listImportBackupsTx,
  loadImportBackupByIdTx,
  pruneImportBackupRingTx,
  saveImportBackupTx,
} from './import-backup-ring.util';

/** In-memory stand-in for the `import_backup` object store. */
const createTx = (): BackupTx & { rows: Map<string, unknown> } => {
  const rows = new Map<string, unknown>();
  return {
    rows,
    get: async <T>(id: string): Promise<T | undefined> => rows.get(id) as T | undefined,
    put: async (value: { id: string }): Promise<void> => {
      rows.set(value.id, value);
    },
    delete: async (id: string): Promise<void> => {
      rows.delete(id);
    },
  } as unknown as BackupTx & { rows: Map<string, unknown> };
};

describe('import backup ring', () => {
  const save = (
    tx: BackupTx,
    state: unknown,
    reason: ImportBackupReason,
    protectBackupId?: string,
  ): Promise<{ backupId: string }> =>
    saveImportBackupTx(tx, state, {
      reason,
      taskCount: 1,
      ...(protectBackupId ? { protectBackupId } : {}),
    });

  it('keeps at most IMPORT_BACKUP_RING_SIZE snapshots', async () => {
    const tx = createTx();
    for (let i = 0; i < IMPORT_BACKUP_RING_SIZE + 2; i++) {
      await save(tx, { i }, 'LOCAL_IMPORT');
    }
    expect((await listImportBackupsTx(tx)).length).toBe(IMPORT_BACKUP_RING_SIZE);
  });

  it('does not rotate out the entry currently being restored', async () => {
    const tx = createTx();
    // The oldest entry is the one holding the user's pre-loss data.
    const oldest = await save(tx, { pre: 'loss' }, 'REMOTE_IMPORT');
    for (let i = 0; i < IMPORT_BACKUP_RING_SIZE - 1; i++) {
      await save(tx, { i }, 'REMOTE_IMPORT');
    }
    expect(await loadImportBackupByIdTx(tx, oldest.backupId)).not.toBeNull();

    // Restoring it writes a pre-restore LOCAL_IMPORT capture into the same
    // full ring. Without the protection that capture evicts — and physically
    // deletes — the snapshot being restored, so a failure later in the import
    // leaves nothing to retry.
    await save(tx, { current: true }, 'LOCAL_IMPORT', oldest.backupId);

    const kept = await listImportBackupsTx(tx);
    expect(kept.map((e) => e.backupId)).toContain(oldest.backupId);
    expect(await loadImportBackupByIdTx(tx, oldest.backupId)).not.toBeNull();
    expect(kept.length).toBe(IMPORT_BACKUP_RING_SIZE);
  });

  it('does not evict the entry being restored when the quota prune runs mid-restore', async () => {
    const tx = createTx();
    const oldest = await save(tx, { pre: 'loss' }, 'REMOTE_IMPORT');
    for (let i = 0; i < IMPORT_BACKUP_RING_SIZE - 1; i++) {
      await save(tx, { i }, 'REMOTE_IMPORT');
    }

    // The pre-restore capture hit the storage quota, so the ring is pruned to
    // make room before the capture is retried. Without the protection this
    // keeps only the newest capture and deletes the snapshot being restored.
    await pruneImportBackupRingTx(tx, 1, oldest.backupId);

    const kept = await listImportBackupsTx(tx);
    expect(kept.map((e) => e.backupId)).toContain(oldest.backupId);
    expect(await loadImportBackupByIdTx(tx, oldest.backupId)).not.toBeNull();
    // The prune still frees space; the protected entry is a floor, not a no-op.
    expect(kept.length).toBeLessThan(IMPORT_BACKUP_RING_SIZE);
  });

  // Both privileged slots (the entry being restored, and the newest
  // pre-replacement capture) can be filled while only one is asked for. Keeping
  // both frees one slot fewer than requested, so the quota retry that triggered
  // the prune hits QuotaExceededError again.
  it('never keeps more entries than asked for, even with both slots privileged', async () => {
    const tx = createTx();
    const oldest = await save(tx, { pre: 'loss' }, 'REMOTE_IMPORT');
    for (let i = 0; i < IMPORT_BACKUP_RING_SIZE - 1; i++) {
      await save(tx, { i }, 'REMOTE_IMPORT');
    }

    await pruneImportBackupRingTx(tx, 1, oldest.backupId);

    const kept = await listImportBackupsTx(tx);
    expect(kept.length).toBe(1);
    // The entry being restored outranks the guarded capture for the one slot.
    expect(kept[0].backupId).toBe(oldest.backupId);
  });

  it('still guards the newest pre-replacement capture from a plain restore', async () => {
    const tx = createTx();
    const remote = await save(tx, { remote: true }, 'REMOTE_IMPORT');
    for (let i = 0; i < IMPORT_BACKUP_RING_SIZE; i++) {
      await save(tx, { i }, 'LOCAL_IMPORT');
    }
    const kept = await listImportBackupsTx(tx);
    expect(kept.map((e) => e.backupId)).toContain(remote.backupId);
  });
});

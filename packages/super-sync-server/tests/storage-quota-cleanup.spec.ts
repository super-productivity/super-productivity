/**
 * Tests for storage quota cleanup functionality.
 *
 * Tests the deleteOldestRestorePointAndOps method and auto-cleanup logic
 * when storage quota is exceeded.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { uuidv7 } from 'uuidv7';

// Store for test data
let testOperations: Map<string, any>;
let testUsers: Map<number, any>;
let testUserSyncStates: Map<number, any>;
let serverSeqCounter: number;

const matchesOperationTypeWhere = (op: any, where: any): boolean => {
  if (where?.opType?.in && !where.opType.in.includes(op.opType)) {
    return false;
  }
  if (where?.OR) {
    return where.OR.some((clause: any) => {
      if (clause.opType?.in) {
        return clause.opType.in.includes(op.opType);
      }
      if (typeof clause.opType === 'string' && clause.opType !== op.opType) {
        return false;
      }
      if (clause.repairBaseServerSeq?.not === null) {
        return op.repairBaseServerSeq !== null && op.repairBaseServerSeq !== undefined;
      }
      return true;
    });
  }
  return true;
};

// Mock the database module with Prisma mocks
vi.mock('../src/db', () => {
  return {
    prisma: {
      $transaction: vi.fn().mockImplementation(async (callback: any) => {
        const tx = {
          operation: {
            create: vi.fn().mockImplementation(async (args: any) => {
              serverSeqCounter++;
              const op = {
                ...args.data,
                serverSeq: serverSeqCounter,
                receivedAt: BigInt(Date.now()),
              };
              testOperations.set(args.data.id, op);
              return op;
            }),
            findFirst: vi.fn().mockImplementation(async (args: any) => {
              if (args.where?.id) {
                return testOperations.get(args.where.id) || null;
              }
              if (args.where?.opType?.in) {
                for (const op of Array.from(testOperations.values()).reverse()) {
                  if (
                    args.where.opType.in.includes(op.opType) &&
                    args.where.userId === op.userId
                  ) {
                    return op;
                  }
                }
              }
              return null;
            }),
            findMany: vi.fn().mockImplementation(async (args: any) => {
              const ops = Array.from(testOperations.values());
              return ops
                .filter((op) => {
                  if (args.where?.userId !== undefined && args.where.userId !== op.userId)
                    return false;
                  if (!matchesOperationTypeWhere(op, args.where)) return false;
                  if (args.where?.serverSeq?.lte !== undefined) {
                    if (op.serverSeq > args.where.serverSeq.lte) return false;
                  }
                  if (args.where?.serverSeq?.gt !== undefined) {
                    if (op.serverSeq <= args.where.serverSeq.gt) return false;
                  }
                  return true;
                })
                .sort((a, b) => {
                  // Handle orderBy
                  if (args.orderBy?.serverSeq === 'asc') {
                    return a.serverSeq - b.serverSeq;
                  }
                  if (args.orderBy?.serverSeq === 'desc') {
                    return b.serverSeq - a.serverSeq;
                  }
                  return a.serverSeq - b.serverSeq;
                });
            }),
            deleteMany: vi.fn().mockImplementation(async (args: any) => {
              let count = 0;
              const toDelete: string[] = [];
              for (const [id, op] of testOperations.entries()) {
                if (args.where?.userId !== undefined && args.where.userId !== op.userId)
                  continue;
                if (args.where?.serverSeq?.lte !== undefined) {
                  if (op.serverSeq <= args.where.serverSeq.lte) {
                    toDelete.push(id);
                    count++;
                  }
                }
              }
              for (const id of toDelete) {
                testOperations.delete(id);
              }
              return { count };
            }),
            aggregate: vi.fn().mockResolvedValue({ _min: { serverSeq: 1 } }),
          },
          userSyncState: {
            findUnique: vi.fn().mockImplementation(async (args: any) => {
              return testUserSyncStates.get(args.where.userId) || null;
            }),
            upsert: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
          },
          syncDevice: {
            upsert: vi.fn().mockResolvedValue({}),
            count: vi.fn().mockResolvedValue(1),
          },
          // Upload transaction writes the storage counter atomically via $executeRaw.
          $executeRaw: vi.fn().mockResolvedValue(0),
        };
        return callback(tx);
      }),
      operation: {
        findFirst: vi.fn().mockImplementation(async (args: any) => {
          if (args.where?.id) {
            return testOperations.get(args.where.id) || null;
          }
          if (args.where?.opType?.in) {
            for (const op of Array.from(testOperations.values()).reverse()) {
              if (
                args.where.opType.in.includes(op.opType) &&
                args.where.userId === op.userId
              ) {
                return op;
              }
            }
          }
          return null;
        }),
        findMany: vi.fn().mockImplementation(async (args: any) => {
          const ops = Array.from(testOperations.values());
          return ops
            .filter((op) => {
              if (args.where?.userId !== undefined && args.where.userId !== op.userId)
                return false;
              if (!matchesOperationTypeWhere(op, args.where)) return false;
              if (args.where?.serverSeq?.lte !== undefined) {
                if (op.serverSeq > args.where.serverSeq.lte) return false;
              }
              if (args.where?.serverSeq?.gt !== undefined) {
                if (op.serverSeq <= args.where.serverSeq.gt) return false;
              }
              return true;
            })
            .sort((a, b) => {
              if (args.orderBy?.serverSeq === 'asc') {
                return a.serverSeq - b.serverSeq;
              }
              if (args.orderBy?.serverSeq === 'desc') {
                return b.serverSeq - a.serverSeq;
              }
              return a.serverSeq - b.serverSeq;
            });
        }),
        deleteMany: vi.fn().mockImplementation(async (args: any) => {
          let count = 0;
          const toDelete: string[] = [];
          for (const [id, op] of testOperations.entries()) {
            if (args.where?.userId !== undefined && args.where.userId !== op.userId)
              continue;
            if (args.where?.serverSeq?.lte !== undefined) {
              if (op.serverSeq <= args.where.serverSeq.lte) {
                toDelete.push(id);
                count++;
              }
            }
          }
          for (const id of toDelete) {
            testOperations.delete(id);
          }
          return { count };
        }),
        aggregate: vi.fn().mockResolvedValue({ _min: { serverSeq: 1 } }),
      },
      userSyncState: {
        findUnique: vi.fn().mockImplementation(async (args: any) => {
          return testUserSyncStates.get(args.where.userId) || null;
        }),
        upsert: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({}),
        findMany: vi.fn().mockResolvedValue([]),
      },
      syncDevice: {
        upsert: vi.fn().mockResolvedValue({}),
        count: vi.fn().mockResolvedValue(1),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      user: {
        findUnique: vi.fn().mockImplementation(async (args: any) => {
          return testUsers.get(args.where.id) || null;
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      $queryRaw: vi
        .fn()
        .mockImplementation(async (query, userIdArg, deleteUpToSeqArg) => {
          // The same mock serves two SQL shapes:
          //  1. calculateStorageUsage's SUM(payload_bytes) reconcile
          //     — returns `[{ operations_bytes, snapshot_bytes, has_unbackfilled }]`.
          //  2. deleteOldestRestorePointAndOps's bounded full-state sum
          //     filtered by `op_type IN (SYNC_IMPORT, BACKUP_IMPORT, REPAIR)`
          //     — returns `[{ exact_bytes, full_state_count }]`.
          // Detect by inspecting the SQL template fragments.
          const queryParts = query as unknown as TemplateStringsArray;
          const sql = Array.isArray(queryParts) ? queryParts.join('') : '';
          const isFullStateScan = sql.includes('op_type IN');

          let totalBytes = BigInt(0);
          let fullStateCount = BigInt(0);
          for (const op of testOperations.values()) {
            if (typeof userIdArg === 'number' && op.userId !== userIdArg) {
              continue;
            }
            if (typeof deleteUpToSeqArg === 'number' && op.serverSeq > deleteUpToSeqArg) {
              continue;
            }
            const isRestorePoint =
              op.opType === 'SYNC_IMPORT' ||
              op.opType === 'BACKUP_IMPORT' ||
              op.opType === 'REPAIR';
            if (isFullStateScan && !isRestorePoint) {
              continue;
            }
            const payloadSize = op.payload ? JSON.stringify(op.payload).length : 0;
            const clockSize = op.vectorClock ? JSON.stringify(op.vectorClock).length : 0;
            totalBytes += BigInt(payloadSize + clockSize);
            if (isRestorePoint) fullStateCount++;
          }

          if (isFullStateScan) {
            return [{ exact_bytes: totalBytes, full_state_count: fullStateCount }];
          }
          return [
            {
              operations_bytes: totalBytes,
              snapshot_bytes: BigInt(0),
              has_unbackfilled: false,
            },
          ];
        }),
      // decrementStorageUsage uses $executeRaw with a clamped UPDATE.
      // Simulate by mutating the matching user's storageUsedBytes in-place.
      $executeRaw: vi.fn().mockImplementation(async (...args: unknown[]) => {
        const interpolated = args.slice(1);
        const delta = interpolated.find((v) => typeof v === 'bigint') as
          | bigint
          | undefined;
        const uid = interpolated.find((v) => typeof v === 'number') as number | undefined;
        if (delta === undefined || uid === undefined) return 0;
        const user = testUsers.get(uid);
        if (!user) return 0;
        const current = BigInt(user.storageUsedBytes ?? 0);
        const next = current > delta ? current - delta : BigInt(0);
        testUsers.set(uid, { ...user, storageUsedBytes: next });
        return 1;
      }),
    },
    initDb: vi.fn(),
    getDb: vi.fn(),
  };
});

// Mock auth module
vi.mock('../src/auth', () => ({
  verifyToken: vi
    .fn()
    .mockResolvedValue({ valid: true, userId: 1, email: 'test@test.com' }),
}));

// Mock zlib for snapshot compression. Provides both sync (legacy) and async
// callback-style functions so promisify(zlib.gzip)/promisify(zlib.gunzip)
// work as expected in snapshot.service.ts.
vi.mock('zlib', () => ({
  gzipSync: vi.fn().mockImplementation((data) => Buffer.from(data)),
  gunzipSync: vi.fn().mockImplementation((data) => data),
  gzip: vi.fn().mockImplementation((data, cb) => cb(null, Buffer.from(data))),
  gunzip: vi.fn().mockImplementation((data, optsOrCb, maybeCb) => {
    const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
    cb(null, data);
  }),
}));

// Helper to create operation
const createOp = (
  clientId: string,
  userId: number,
  overrides: Partial<{
    id: string;
    actionType: string;
    opType: string;
    entityType: string;
    entityId: string;
    payload: unknown;
    vectorClock: Record<string, number>;
    timestamp: number;
    schemaVersion: number;
    repairBaseServerSeq: number;
  }> = {},
) => {
  serverSeqCounter++;
  const op = {
    id: overrides.id || uuidv7(),
    clientId,
    userId,
    actionType: overrides.actionType || 'ADD_TASK',
    opType: overrides.opType || 'CRT',
    entityType: overrides.entityType || 'TASK',
    entityId: overrides.entityId || `task-${serverSeqCounter}`,
    payload: overrides.payload || { title: 'Test Task' },
    vectorClock: overrides.vectorClock || {},
    clientTimestamp: BigInt(overrides.timestamp || Date.now()),
    receivedAt: BigInt(Date.now()),
    schemaVersion: overrides.schemaVersion || 1,
    serverSeq: serverSeqCounter,
    isPayloadEncrypted: false,
    repairBaseServerSeq: overrides.repairBaseServerSeq,
  };
  testOperations.set(op.id, op);
  return op;
};

// Helper to create a restore point (SYNC_IMPORT operation)
const createRestorePoint = (
  clientId: string,
  userId: number,
  opType: 'SYNC_IMPORT' | 'BACKUP_IMPORT' | 'REPAIR' = 'SYNC_IMPORT',
) => {
  return createOp(clientId, userId, {
    actionType: '[SP_ALL] Load(import) all data',
    opType,
    entityType: 'ALL',
    payload: { globalConfig: {}, tasks: {} },
    repairBaseServerSeq: opType === 'REPAIR' ? serverSeqCounter : undefined,
  });
};

describe('Storage Quota Cleanup', () => {
  const userId = 1;
  const clientId = 'test-device-1';

  beforeEach(() => {
    // Reset test data
    testOperations = new Map();
    testUsers = new Map();
    testUserSyncStates = new Map();
    serverSeqCounter = 0;

    // Create test user with storage info
    testUsers.set(userId, {
      id: userId,
      email: 'test@test.com',
      storageUsedBytes: BigInt(0),
      storageQuotaBytes: BigInt(100 * 1024 * 1024), // 100MB
    });

    vi.clearAllMocks();
  });

  describe('deleteOldestRestorePointAndOps', () => {
    it('should return failure when no restore points exist', async () => {
      // Import after mocks are set up
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // Create some regular operations (no restore points)
      createOp(clientId, userId);
      createOp(clientId, userId);
      createOp(clientId, userId);

      const result = await service.deleteOldestRestorePointAndOps(userId);

      expect(result.success).toBe(false);
      expect(result.deletedCount).toBe(0);
      expect(result.freedBytes).toBe(0);
    });

    it('should delete oldest restore point and all ops before it when 2+ restore points exist', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // Create: op1, op2, RESTORE1, op4, op5, RESTORE2, op7
      createOp(clientId, userId); // seq 1
      createOp(clientId, userId); // seq 2
      createRestorePoint(clientId, userId); // seq 3 - oldest restore point
      createOp(clientId, userId); // seq 4
      createOp(clientId, userId); // seq 5
      createRestorePoint(clientId, userId); // seq 6 - newer restore point
      createOp(clientId, userId); // seq 7

      expect(testOperations.size).toBe(7);

      const result = await service.deleteOldestRestorePointAndOps(userId);

      expect(result.success).toBe(true);
      expect(result.deletedCount).toBe(3); // ops 1, 2, 3 (oldest restore point)
      expect(testOperations.size).toBe(4); // ops 4, 5, 6, 7 remain
    });

    it('should not run pg_column_size during cleanup-delete', async () => {
      // The cleanup path used to SUM(pg_column_size(payload)) over deleted
      // ranges, which forced PostgreSQL to detoast payloads and caused the
      // production disk-I/O DoS. Exact cleanup accounting now uses the
      // write-time payload_bytes column.
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      const { prisma } = await import('../src/db');
      initSyncService();
      const service = getSyncService();

      createRestorePoint(clientId, userId);
      createOp(clientId, userId);
      createRestorePoint(clientId, userId);

      vi.mocked(prisma.$queryRaw).mockClear();

      await service.deleteOldestRestorePointAndOps(userId);

      const offendingCalls = vi.mocked(prisma.$queryRaw).mock.calls.filter((call) => {
        const queryParts = call[0] as unknown as TemplateStringsArray;
        const sql = Array.from(queryParts).join('');
        return sql.includes('pg_column_size');
      });
      expect(offendingCalls).toHaveLength(0);
    });

    it('should only fetch enough restore points to decide cleanup behavior', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      const { prisma } = await import('../src/db');
      initSyncService();
      const service = getSyncService();

      createRestorePoint(clientId, userId);
      createOp(clientId, userId);
      createRestorePoint(clientId, userId);

      vi.mocked(prisma.operation.findMany).mockClear();

      await service.deleteOldestRestorePointAndOps(userId);

      expect(prisma.operation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { serverSeq: 'asc' },
          select: { serverSeq: true, opType: true },
          take: 2,
        }),
      );
    });

    it('should keep single restore point but delete ops before it', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // Create: op1, op2, RESTORE1, op4, op5
      createOp(clientId, userId); // seq 1
      createOp(clientId, userId); // seq 2
      createRestorePoint(clientId, userId); // seq 3 - only restore point
      createOp(clientId, userId); // seq 4
      createOp(clientId, userId); // seq 5

      expect(testOperations.size).toBe(5);

      const result = await service.deleteOldestRestorePointAndOps(userId);

      expect(result.success).toBe(true);
      expect(result.deletedCount).toBe(2); // ops 1, 2 (before restore point)
      expect(testOperations.size).toBe(3); // ops 3, 4, 5 remain (restore point kept)
    });

    it('should return failure when restore point is at seq 1 with no ops before it', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // Create: RESTORE1 (at seq 1), op2, op3
      createRestorePoint(clientId, userId); // seq 1 - only restore point
      createOp(clientId, userId); // seq 2
      createOp(clientId, userId); // seq 3

      expect(testOperations.size).toBe(3);

      const result = await service.deleteOldestRestorePointAndOps(userId);

      // With only one restore point at seq 1, deleteUpToSeq = 0, nothing to delete
      expect(result.success).toBe(false);
      expect(result.deletedCount).toBe(0);
      expect(testOperations.size).toBe(3); // all ops remain
    });

    it('should handle BACKUP_IMPORT as restore point', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      createOp(clientId, userId); // seq 1
      createRestorePoint(clientId, userId, 'BACKUP_IMPORT'); // seq 2
      createOp(clientId, userId); // seq 3
      createRestorePoint(clientId, userId, 'SYNC_IMPORT'); // seq 4

      const result = await service.deleteOldestRestorePointAndOps(userId);

      expect(result.success).toBe(true);
      expect(result.deletedCount).toBe(2); // ops 1, 2
    });

    it('should handle REPAIR as restore point', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      createOp(clientId, userId); // seq 1
      createRestorePoint(clientId, userId, 'REPAIR'); // seq 2
      createOp(clientId, userId); // seq 3
      createRestorePoint(clientId, userId, 'REPAIR'); // seq 4

      const result = await service.deleteOldestRestorePointAndOps(userId);

      expect(result.success).toBe(true);
      expect(result.deletedCount).toBe(2); // ops 1, 2
    });

    it('should not prune history using a legacy REPAIR without a causal base', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      createOp(clientId, userId); // seq 1
      createOp(clientId, userId, {
        opType: 'REPAIR',
        entityType: 'ALL',
        payload: { globalConfig: {}, tasks: {} },
      }); // seq 2, legacy marker absent
      createOp(clientId, userId); // seq 3

      const result = await service.deleteOldestRestorePointAndOps(userId);

      expect(result).toEqual({ deletedCount: 0, freedBytes: 0, success: false });
      expect(testOperations.size).toBe(3);
    });
  });

  describe('Storage quota with auto-cleanup', () => {
    it('should recalculate storage when quota check fails', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // Set user with stale high storage usage (simulating stale cache)
      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(200 * 1024 * 1024), // 200MB (stale value)
        storageQuotaBytes: BigInt(100 * 1024 * 1024), // 100MB quota
      });

      // First check should fail (using stale cache)
      const firstCheck = await service.checkStorageQuota(userId, 1000);
      expect(firstCheck.allowed).toBe(false);
      expect(firstCheck.currentUsage).toBe(200 * 1024 * 1024);
    });

    it('should allow upload after storage recalculation shows actual usage is lower', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // After updateStorageUsage is called, the mock returns 0 from $queryRaw
      // So the actual storage is much lower than the stale cache
      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(50 * 1024 * 1024), // 50MB actual
        storageQuotaBytes: BigInt(100 * 1024 * 1024), // 100MB quota
      });

      const check = await service.checkStorageQuota(userId, 1000);
      expect(check.allowed).toBe(true);
      expect(check.currentUsage).toBe(50 * 1024 * 1024);
    });
  });

  describe('freeStorageForUpload - iterative cleanup', () => {
    it('should return success immediately if quota is already satisfied', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // User has plenty of space
      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(10 * 1024 * 1024), // 10MB used
        storageQuotaBytes: BigInt(100 * 1024 * 1024), // 100MB quota
      });

      const result = await service.freeStorageForUpload(userId, 1000);

      expect(result.success).toBe(true);
      expect(result.freedBytes).toBe(0);
      expect(result.deletedRestorePoints).toBe(0);
      expect(result.deletedOps).toBe(0);
    });

    it('should return failure when no restore points exist and quota exceeded', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // User is over quota with no restore points
      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(150 * 1024 * 1024), // 150MB used
        storageQuotaBytes: BigInt(100 * 1024 * 1024), // 100MB quota
      });

      // Create some regular operations (no restore points)
      createOp(clientId, userId);
      createOp(clientId, userId);

      const result = await service.freeStorageForUpload(userId, 1000);

      expect(result.success).toBe(false);
      expect(result.freedBytes).toBe(0);
      expect(result.deletedRestorePoints).toBe(0);
      expect(result.deletedOps).toBe(0);
    });

    it('should only fetch enough restore points before each cleanup iteration', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      const { prisma } = await import('../src/db');
      initSyncService();
      const service = getSyncService();

      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(150 * 1024 * 1024),
        storageQuotaBytes: BigInt(100 * 1024 * 1024),
      });

      createRestorePoint(clientId, userId);
      createOp(clientId, userId);
      createRestorePoint(clientId, userId);

      vi.mocked(prisma.operation.findMany).mockClear();

      await service.freeStorageForUpload(userId, 1000);

      expect(prisma.operation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { serverSeq: 'asc' },
          select: { serverSeq: true },
          take: 2,
        }),
      );
    });

    it('should return failure when only one restore point exists', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // User is over quota
      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(150 * 1024 * 1024), // 150MB used
        storageQuotaBytes: BigInt(100 * 1024 * 1024), // 100MB quota
      });

      // Create: op1, RESTORE1 (only one), op3
      createOp(clientId, userId); // seq 1
      createRestorePoint(clientId, userId); // seq 2 - only restore point
      createOp(clientId, userId); // seq 3

      const result = await service.freeStorageForUpload(userId, 1000);

      // Should fail because we can't delete the only restore point
      expect(result.success).toBe(false);
      // May have deleted ops before the restore point but still not enough space
      expect(result.deletedRestorePoints).toBe(0);
    });

    // Production 2026-12-18: an over-quota account whose only restore point is a
    // causal REPAIR got 413 on every upload because cleanup refused to touch the
    // single restore point's prefix, which that snapshot already contains.
    it('should free the prefix of the only restore point and keep it plus everything after it', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      const quota = 100 * 1024 * 1024;
      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(quota + 3000),
        storageQuotaBytes: BigInt(quota),
      });

      for (let i = 0; i < 5; i++) createOp(clientId, userId); // seq 1-5: prefix
      const repair = createRestorePoint(clientId, userId, 'REPAIR'); // seq 6
      const after1 = createOp(clientId, userId); // seq 7
      const after2 = createOp(clientId, userId); // seq 8

      const result = await service.freeStorageForUpload(userId, 1000);

      expect(result.success).toBe(true);
      expect(result.deletedRestorePoints).toBe(0);
      expect(result.deletedOps).toBe(5);
      // The restore point is now the lowest row, so a client behind it is
      // fast-forwarded to it and replay starts from a full state.
      const remaining = Array.from(testOperations.values())
        .sort((a, b) => a.serverSeq - b.serverSeq)
        .map((op) => op.id);
      expect(remaining).toEqual([repair.id, after1.id, after2.id]);
    });

    it('should report failure without deleting anything past the only restore point when its prefix is not enough', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(500 * 1024 * 1024),
        storageQuotaBytes: BigInt(100 * 1024 * 1024),
      });

      createOp(clientId, userId); // seq 1
      createOp(clientId, userId); // seq 2
      createRestorePoint(clientId, userId, 'REPAIR'); // seq 3
      createOp(clientId, userId); // seq 4

      const result = await service.freeStorageForUpload(userId, 1000);

      expect(result.success).toBe(false);
      expect(result.deletedRestorePoints).toBe(0);
      expect(result.deletedOps).toBe(2);
      expect(
        Array.from(testOperations.values())
          .map((op) => op.serverSeq)
          .sort((a, b) => a - b),
      ).toEqual([3, 4]);
    });

    it('should not prune behind a sole legacy REPAIR without a causal base', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(150 * 1024 * 1024),
        storageQuotaBytes: BigInt(100 * 1024 * 1024),
      });

      createOp(clientId, userId); // seq 1
      createOp(clientId, userId, { opType: 'REPAIR', entityType: 'ALL' }); // seq 2, no base

      const result = await service.freeStorageForUpload(userId, 1000);

      expect(result.success).toBe(false);
      expect(result.deletedOps).toBe(0);
      expect(testOperations.size).toBe(2);
    });

    it('should delete restore points iteratively until quota is satisfied', async () => {
      // Counter is now decremented incrementally by deleteOldestRestorePointAndOps
      // via $executeRaw (mocked above to mutate testUsers), so the loop can
      // detect progress without per-row pg_column_size scans.
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // Start a few KB above quota so cleanup's approximate decrement
      // (count * 1024) can bring us under within a few iterations.
      const quota = 100 * 1024 * 1024;
      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(quota + 3000),
        storageQuotaBytes: BigInt(quota),
      });

      // Create: RESTORE1, ops, RESTORE2, ops, RESTORE3, ops, RESTORE4 (current)
      createRestorePoint(clientId, userId); // seq 1 - oldest
      createOp(clientId, userId); // seq 2
      createOp(clientId, userId); // seq 3
      createRestorePoint(clientId, userId); // seq 4
      createOp(clientId, userId); // seq 5
      createOp(clientId, userId); // seq 6
      createRestorePoint(clientId, userId); // seq 7
      createOp(clientId, userId); // seq 8
      createRestorePoint(clientId, userId); // seq 9 - newest (must keep)

      expect(testOperations.size).toBe(9);

      const result = await service.freeStorageForUpload(userId, 1000);

      expect(result.success).toBe(true);
      expect(result.deletedRestorePoints).toBeGreaterThanOrEqual(1);
      expect(result.deletedOps).toBeGreaterThan(0);
      expect(result.freedBytes).toBeGreaterThan(0);
    });

    it('should keep cleaning if exact reconcile disproves approximate success', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      const quota = 100 * 1024 * 1024;
      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(quota + 1000),
        storageQuotaBytes: BigInt(quota),
      });

      // Use a larger payload so the exact payload_bytes measurement for the
      // restore point produces a freedBytes value comparable to the realistic
      // 20MB-scale payloads this code path was tuned for. With tiny payloads
      // (`{}`), exact accounting would mean each iteration barely dents the
      // counter and the success-then-reconcile-disproves flow this test
      // exercises never fires.
      const restorePayload = { state: 'x'.repeat(2000) };
      createOp(clientId, userId, { opType: 'SYNC_IMPORT', payload: restorePayload }); // seq 1 - first approximate delete
      createOp(clientId, userId); // seq 2
      createOp(clientId, userId, { opType: 'SYNC_IMPORT', payload: restorePayload }); // seq 3 - second delete needed
      createOp(clientId, userId); // seq 4
      createOp(clientId, userId, { opType: 'SYNC_IMPORT', payload: restorePayload }); // seq 5 - must keep

      let reconcileCalls = 0;
      const storageQuotaService = (
        service as unknown as {
          storageQuotaService: { updateStorageUsage: (userId: number) => Promise<void> };
        }
      ).storageQuotaService;
      storageQuotaService.updateStorageUsage = async () => {
        reconcileCalls++;
        const current = testUsers.get(userId);
        testUsers.set(userId, {
          ...current,
          // First reconcile says the approximate 1KB decrement was too optimistic.
          // Second reconcile says enough real storage has been freed.
          storageUsedBytes:
            reconcileCalls === 1 ? BigInt(quota + 500) : BigInt(quota - 500),
        });
      };

      const result = await service.freeStorageForUpload(userId, 0);

      expect(result.success).toBe(true);
      expect(result.deletedRestorePoints).toBe(2);
      expect(result.deletedOps).toBe(3);
      expect(reconcileCalls).toBe(2);
    });

    it('should stop when only one restore point remains even if quota still exceeded', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // User way over quota - can't be fixed by cleanup
      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(500 * 1024 * 1024), // 500MB used
        storageQuotaBytes: BigInt(100 * 1024 * 1024), // 100MB quota
      });

      // Create: op1, RESTORE1 (seq 2), op3, RESTORE2 (seq 4)
      createOp(clientId, userId); // seq 1 - will be deleted
      createRestorePoint(clientId, userId); // seq 2 - oldest restore point, will be deleted
      createOp(clientId, userId); // seq 3 - prefix of the last restore point, will be deleted
      createRestorePoint(clientId, userId); // seq 4 - must keep (only one left)

      const result = await service.freeStorageForUpload(userId, 1000);

      // Should fail because we can only delete down to 1 restore point
      expect(result.success).toBe(false);
      expect(result.deletedRestorePoints).toBe(1);
      // ops 1 and 2 (restore point at seq 2), then op 3: the remaining
      // restore point's snapshot contains it
      expect(result.deletedOps).toBe(3);

      // Only the newest restore point survives
      expect(testOperations.size).toBe(1);
      const remainingOps = Array.from(testOperations.values());
      expect(remainingOps[0].serverSeq).toBe(4);
      expect(remainingOps[0].opType).toBe('SYNC_IMPORT');
    });

    it('should return stats even when cleanup fails', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // User over quota
      testUsers.set(userId, {
        id: userId,
        email: 'test@test.com',
        storageUsedBytes: BigInt(200 * 1024 * 1024),
        storageQuotaBytes: BigInt(100 * 1024 * 1024),
      });

      // Create: op, RESTORE1, op, RESTORE2
      createOp(clientId, userId); // seq 1
      createRestorePoint(clientId, userId); // seq 2
      createOp(clientId, userId); // seq 3
      createRestorePoint(clientId, userId); // seq 4

      const result = await service.freeStorageForUpload(userId, 1000);

      // Even if it fails, should report what was cleaned
      expect(result.freedBytes).toBeGreaterThanOrEqual(0);
      expect(result.deletedRestorePoints).toBeGreaterThanOrEqual(0);
      expect(result.deletedOps).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Stale snapshot cache cleanup', () => {
    it('should clear snapshot cache when deleted ops include the cached snapshot seq', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      const { prisma } = await import('../src/db');
      initSyncService();
      const service = getSyncService();

      // Set up user sync state with cached snapshot at seq 2
      testUserSyncStates.set(userId, {
        userId,
        lastSeq: 10,
        lastSnapshotSeq: 2, // Cached snapshot is at seq 2
        snapshotData: Buffer.from('cached-snapshot'),
        snapshotAt: BigInt(Date.now()),
      });

      // Create: op1, RESTORE1 (seq 2 - matches cache), op3, RESTORE2
      createOp(clientId, userId); // seq 1
      createRestorePoint(clientId, userId); // seq 2 - oldest restore point (matches cache)
      createOp(clientId, userId); // seq 3
      createRestorePoint(clientId, userId); // seq 4 - newer

      const result = await service.deleteOldestRestorePointAndOps(userId);

      expect(result.success).toBe(true);
      expect(result.deletedCount).toBe(2); // ops 1, 2

      // Verify snapshot cache was cleared (update was called with null values)
      expect(prisma.userSyncState.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId },
          data: expect.objectContaining({
            snapshotData: null,
            lastSnapshotSeq: null,
            snapshotAt: null,
          }),
        }),
      );
    });

    it('should NOT clear snapshot cache when cached seq is after deleted ops', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      const { prisma } = await import('../src/db');
      initSyncService();
      const service = getSyncService();

      // Set up user sync state with cached snapshot at seq 5 (after what we'll delete)
      testUserSyncStates.set(userId, {
        userId,
        lastSeq: 10,
        lastSnapshotSeq: 5, // Cached snapshot is at seq 5
        snapshotData: Buffer.from('cached-snapshot'),
        snapshotAt: BigInt(Date.now()),
      });

      // Create: op1, RESTORE1 (seq 2), op3, RESTORE2 (seq 4), op5
      createOp(clientId, userId); // seq 1
      createRestorePoint(clientId, userId); // seq 2 - oldest restore point
      createOp(clientId, userId); // seq 3
      createRestorePoint(clientId, userId); // seq 4 - newer
      createOp(clientId, userId); // seq 5 (cache points here)

      // Clear mock call history
      (prisma.userSyncState.update as any).mockClear();

      const result = await service.deleteOldestRestorePointAndOps(userId);

      expect(result.success).toBe(true);
      expect(result.deletedCount).toBe(2); // ops 1, 2

      // Verify snapshot cache was NOT cleared (update was called but not with null values)
      const updateCalls = (prisma.userSyncState.update as any).mock.calls;
      const nullDataCalls = updateCalls.filter(
        (call: any) =>
          call[0]?.data?.snapshotData === null && call[0]?.data?.lastSnapshotSeq === null,
      );
      expect(nullDataCalls.length).toBe(0);
    });

    it('should clear snapshot cache when cached seq equals deleteUpToSeq exactly', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      const { prisma } = await import('../src/db');
      initSyncService();
      const service = getSyncService();

      // Set up user sync state with cached snapshot exactly at seq 2
      testUserSyncStates.set(userId, {
        userId,
        lastSeq: 10,
        lastSnapshotSeq: 2, // Exactly at the restore point we'll delete
        snapshotData: Buffer.from('cached-snapshot'),
        snapshotAt: BigInt(Date.now()),
      });

      // Create: op1, RESTORE1 (seq 2), op3, RESTORE2 (seq 4)
      createOp(clientId, userId); // seq 1
      createRestorePoint(clientId, userId); // seq 2 - will be deleted
      createOp(clientId, userId); // seq 3
      createRestorePoint(clientId, userId); // seq 4

      const result = await service.deleteOldestRestorePointAndOps(userId);

      expect(result.success).toBe(true);

      // Verify snapshot cache was cleared
      expect(prisma.userSyncState.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId },
          data: expect.objectContaining({
            snapshotData: null,
            lastSnapshotSeq: null,
            snapshotAt: null,
          }),
        }),
      );
    });

    it('should not crash when no cached snapshot exists', async () => {
      const { initSyncService, getSyncService } =
        await import('../src/sync/sync.service');
      initSyncService();
      const service = getSyncService();

      // No cached snapshot (lastSnapshotSeq is null)
      testUserSyncStates.set(userId, {
        userId,
        lastSeq: 10,
        lastSnapshotSeq: null,
        snapshotData: null,
        snapshotAt: null,
      });

      // Create: op1, RESTORE1, op3, RESTORE2
      createOp(clientId, userId); // seq 1
      createRestorePoint(clientId, userId); // seq 2
      createOp(clientId, userId); // seq 3
      createRestorePoint(clientId, userId); // seq 4

      // Should not throw
      const result = await service.deleteOldestRestorePointAndOps(userId);

      expect(result.success).toBe(true);
      expect(result.deletedCount).toBe(2);
    });
  });
});

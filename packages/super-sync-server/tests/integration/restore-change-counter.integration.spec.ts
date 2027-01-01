/**
 * Real-PostgreSQL coverage for the change-counter step after a server restore
 * (docs/backup-and-recovery.md, #12710).
 *
 * A restore sets `user_sync_state.last_seq` back, so new changes would get
 * numbers that a returning device already counts as seen. The suite runs the
 * documented SQL for one test account, then checks what that device receives.
 *
 * Prerequisites:
 *   `npm run supersync:db` — the db has no fixed host port, so this publishes
 *   one on 55432 and applies the schema.
 *
 * Run with:
 *   DATABASE_URL=postgresql://supersync:superpassword@localhost:55432/supersync_db \
 *     npx vitest run --config vitest.integration.config.ts \
 *     tests/integration/restore-change-counter.integration.spec.ts
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/db';
import { SyncService } from '../../src/sync/sync.service';
import { Operation } from '../../src/sync/sync.types';

const describeWithDb = process.env.DATABASE_URL ? describe : describe.skip;

const USER_ID = 99979;
const CLIENT_A = 'restore-client-a';

const readDocumentedCounterSql = (lastSeq: number): string => {
  const doc = readFileSync(
    resolve(__dirname, '../../docs/backup-and-recovery.md'),
    'utf8',
  );
  const sql = /INSERT INTO user_sync_state[^;]*;/.exec(doc)?.[0];
  if (!sql?.includes('FROM users')) {
    throw new Error('Cannot scope the documented counter step to the test account');
  }
  return sql
    .replace(":'last_seq'", String(lastSeq))
    .replace('FROM users', `FROM users WHERE id = ${USER_ID}`);
};

const makeOp = (id: string, overrides: Partial<Operation> = {}): Operation => ({
  id,
  clientId: CLIENT_A,
  actionType: '[Task] Add',
  opType: 'CRT',
  entityType: 'TASK',
  entityId: id,
  payload: { id, title: id },
  vectorClock: { [CLIENT_A]: 1 },
  timestamp: Date.now(),
  schemaVersion: 1,
  ...overrides,
});

const makeImport = (id: string): Operation =>
  makeOp(id, {
    actionType: '[SP_ALL] Load(import) all data',
    opType: 'SYNC_IMPORT',
    entityType: 'ALL',
    entityId: undefined,
    payload: { appDataComplete: { TASK: {} } },
  });

const makeOps = (prefix: string, count: number): Operation[] =>
  Array.from({ length: count }, (_, i) => makeOp(`${prefix}-${i + 1}`));

describeWithDb('Change counter after a server restore (PostgreSQL)', () => {
  // New instance per call: a restored server starts without in-memory caches.
  const upload = async (ops: Operation[]): Promise<void> => {
    const results = await new SyncService().uploadOps(USER_ID, CLIENT_A, ops);
    expect(results.filter((r) => !r.accepted)).toEqual([]);
  };

  const latestSeq = async (): Promise<number> =>
    (await prisma.userSyncState.findUniqueOrThrow({ where: { userId: USER_ID } }))
      .lastSeq;

  /** What a device gets on its next sync; a reported gap restarts it from 0. */
  const downloadAsReturningDevice = async (sinceSeq: number): Promise<string[]> => {
    const service = new SyncService();
    const first = await service.getOpsSinceWithSeq(USER_ID, sinceSeq);
    const result = first.gapDetected
      ? await service.getOpsSinceWithSeq(USER_ID, 0)
      : first;
    return result.ops.map(({ op }) => op.id);
  };

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { id: USER_ID } });
    await prisma.user.create({
      data: { id: USER_ID, email: 'restore-counter@test.local', isVerified: 1 },
    });
  });

  beforeEach(async () => {
    await prisma.operation.deleteMany({ where: { userId: USER_ID } });
    await prisma.syncDevice.deleteMany({ where: { userId: USER_ID } });
    await prisma.userSyncState.deleteMany({ where: { userId: USER_ID } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: USER_ID } });
    await prisma.$disconnect();
  });

  it('accounts-only restore: a device that returns later gets every new change', async () => {
    // A previous restore raised the counter. Uploads can outpace the clock
    // before another restore, even when both use the same old backup.
    await prisma.$executeRawUnsafe(readDocumentedCounterSql(98_000_000));
    await upload([makeImport('import-before'), ...makeOps('before', 9)]);
    const seenByB = await latestSeq();

    await prisma.operation.deleteMany({ where: { userId: USER_ID } });
    await prisma.userSyncState.deleteMany({ where: { userId: USER_ID } });
    await prisma.$executeRawUnsafe(readDocumentedCounterSql(seenByB));

    // The first device finds an empty server and uploads its full state again.
    expect(await new SyncService().getOpsSinceWithSeq(USER_ID, seenByB)).toMatchObject({
      gapDetected: true,
      latestSeq: 0,
    });
    const newOps = [makeImport('import-after'), ...makeOps('after', 12)];
    await upload(newOps);

    expect(await downloadAsReturningDevice(seenByB)).toEqual(newOps.map((op) => op.id));
  });

  it('full restore: a device ahead of the dump gets every new change', async () => {
    await upload([makeImport('import'), ...makeOps('dumped', 4)]);
    const seqAtDump = await latestSeq();
    await upload(makeOps('lost', 3));
    const seenByB = await latestSeq();

    await prisma.operation.deleteMany({
      where: { userId: USER_ID, serverSeq: { gt: seqAtDump } },
    });
    await prisma.userSyncState.update({
      where: { userId: USER_ID },
      data: { lastSeq: seqAtDump },
    });
    await prisma.$executeRawUnsafe(readDocumentedCounterSql(seenByB));
    const newOps = makeOps('after', 12);
    await upload(newOps);

    expect(await downloadAsReturningDevice(seenByB)).toEqual(
      expect.arrayContaining(newOps.map((op) => op.id)),
    );
  });

  it('never moves a counter back', async () => {
    const higherCounter = 2_000_000_000;
    await prisma.userSyncState.create({
      data: { userId: USER_ID, lastSeq: higherCounter },
    });

    await prisma.$executeRawUnsafe(readDocumentedCounterSql(98_000_000));

    expect(await latestSeq()).toBe(higherCounter);
  });

  it('Restore from History still works for an account with a raised counter', async () => {
    await prisma.userSyncState.create({
      data: { userId: USER_ID, lastSeq: 98_000_000 },
    });
    await upload([makeImport('import'), makeOp('task-1')]);

    const snapshot = await new SyncService().generateSnapshotAtSeq(USER_ID, 98_000_002);

    expect(snapshot.state).toMatchObject({ TASK: { 'task-1': { title: 'task-1' } } });
  });
});

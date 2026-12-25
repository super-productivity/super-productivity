import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { Store } from '@ngrx/store';
import { ConflictResolutionPlannerService } from './conflict-resolution-planner.service';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { CLIENT_ID_PROVIDER } from '../util/client-id.provider';
import { buildEntityRegistry, ENTITY_REGISTRY } from '../core/entity-registry';
import {
  ActionType,
  EntityConflict,
  extractActionPayload,
  Operation,
  OpType,
} from '../core/operation.types';
import { compareVectorClocks, VectorClockComparison } from '../../core/util/vector-clock';

describe('ConflictResolutionPlannerService', () => {
  let service: ConflictResolutionPlannerService;
  let mockStore: jasmine.SpyObj<Store>;

  const edit = (
    changes: Record<string, unknown>,
    over: Partial<Operation> = {},
  ): Operation => ({
    id: `op-${Math.random().toString(36).slice(2)}`,
    clientId: 'clientA',
    actionType: ActionType.TASK_SHARED_UPDATE,
    opType: OpType.Update,
    entityType: 'TASK',
    entityId: 'task-1',
    payload: { task: { id: 'task-1', changes } },
    vectorClock: { clientA: 1 },
    timestamp: 1000,
    schemaVersion: 1,
    ...over,
  });

  /** One conflict per remote op, sharing the local ops, as detection emits them. */
  const conflictsOf = (localOps: Operation[], remoteOps: Operation[]): EntityConflict[] =>
    remoteOps.map((remoteOp) => ({
      entityType: 'TASK',
      entityId: 'task-1',
      localOps,
      remoteOps: [remoteOp],
    }));

  // #12367, on B: A marked the task done (1000), B renamed it (2000), A
  // renamed it again (3000).
  const doneOnA = edit({ isDone: true }, { id: 'r-done', timestamp: 1000 });
  const renameOnA = edit(
    { title: 'A title' },
    { id: 'r-title', vectorClock: { clientA: 2 }, timestamp: 3000 },
  );
  const renameOnB = edit(
    { title: 'B title' },
    { id: 'l-title', clientId: 'clientB', vectorClock: { clientB: 1 }, timestamp: 2000 },
  );

  beforeEach(() => {
    mockStore = jasmine.createSpyObj('Store', ['select']);
    mockStore.select.and.returnValue(of({ id: 'task-1', title: 'B title' }));
    const mockOpLogStore = jasmine.createSpyObj('OperationLogStoreService', [
      'getOpById',
    ]);
    mockOpLogStore.getOpById.and.resolveTo(undefined);

    TestBed.configureTestingModule({
      providers: [
        ConflictResolutionPlannerService,
        { provide: Store, useValue: mockStore },
        { provide: OperationLogStoreService, useValue: mockOpLogStore },
        {
          provide: CLIENT_ID_PROVIDER,
          useValue: { loadClientId: () => Promise.resolve('clientB') },
        },
        { provide: ENTITY_REGISTRY, useValue: buildEntityRegistry() },
      ],
    });
    service = TestBed.inject(ConflictResolutionPlannerService);
  });

  describe('an entity whose conflicts pick different winners (#12367)', () => {
    it('resolves it by one remote win when a later remote write beat every local field', async () => {
      // Alone, the done toggle's conflict would keep B's side and re-send
      // B's undone task over A's done toggle.
      const { lwwResolutions, mergedResolutions } =
        await service._resolveConflictsWithLWW(
          conflictsOf([renameOnB], [doneOnA, renameOnA]),
        );

      expect(mergedResolutions).toEqual([]);
      expect(lwwResolutions.length).toBe(1);
      const [resolution] = lwwResolutions;
      expect(resolution.winner).toBe('remote');
      expect(resolution.localWinOp).toBeUndefined();
      // Both of A's ops apply; only B's rename is superseded.
      expect(resolution.conflict.remoteOps.map((op) => op.id)).toEqual([
        'r-done',
        'r-title',
      ]);
      expect(resolution.conflict.localOps.map((op) => op.id)).toEqual(['l-title']);
    });

    it('re-sends one snapshot that dominates every remote op when the local side wins as a whole', async () => {
      // B's newest op writes only a noise field, so no local field wins a
      // patch, yet the local side is the newer one: the entity's single plan
      // keeps it. One snapshot then covers both conflicts, and its clock
      // dominates both remote ops, so the server cannot reject it as
      // concurrent with either. Residual, as before #12367: the snapshot
      // still carries B's older title over A's newer rename and done toggle.
      mockStore.select.and.returnValue(
        of({ id: 'task-1', title: 'B title', isDone: false, modified: 4000 }),
      );
      const touchOnB = edit(
        { modified: 4000 },
        {
          id: 'l-touch',
          clientId: 'clientB',
          vectorClock: { clientB: 2 },
          timestamp: 4000,
        },
      );

      const { lwwResolutions, mergedResolutions } =
        await service._resolveConflictsWithLWW(
          conflictsOf([renameOnB, touchOnB], [doneOnA, renameOnA]),
        );

      expect(mergedResolutions).toEqual([]);
      expect(lwwResolutions.length).toBe(1);
      const [{ winner, localWinOp }] = lwwResolutions;
      expect(winner).toBe('local');
      expect(localWinOp).toBeDefined();
      expect(localWinOp!.timestamp).toBe(4000);
      expect(extractActionPayload(localWinOp!.payload)['title']).toBe('B title');
      for (const remoteOp of [doneOnA, renameOnA]) {
        expect(compareVectorClocks(localWinOp!.vectorClock, remoteOp.vectorClock)).toBe(
          VectorClockComparison.GREATER_THAN,
        );
      }
    });
  });

  describe('an entity whose remote delete wins (#10861)', () => {
    const deleteOnA = edit(
      {},
      {
        id: 'r-delete',
        actionType: ActionType.TASK_SHARED_DELETE,
        opType: OpType.Delete,
        payload: { task: { id: 'task-1', title: 'A title' } },
        vectorClock: { clientA: 3 },
        timestamp: 3000,
      },
    );
    /** Winner, remote op and the type of the op that answers it, per conflict. */
    const resolve = async (localOps: Operation[]): Promise<unknown[]> => {
      const { lwwResolutions } = await service._resolveConflictsWithLWW(
        conflictsOf(localOps, [doneOnA, deleteOnA]),
      );
      return lwwResolutions.map(({ winner, conflict, localWinOp }) => [
        winner,
        conflict.remoteOps[0].id,
        localWinOp?.opType,
      ]);
    };

    it('sends no copy for a local edit that beat only an older edit', async () => {
      expect(await resolve([renameOnB])).toEqual([
        ['local', 'r-done', undefined],
        ['remote', 'r-delete', undefined],
      ]);
    });

    it('sends the copy of a local edit that beats the delete', async () => {
      expect(await resolve([{ ...renameOnB, timestamp: 4000 }])).toEqual([
        ['local', 'r-done', OpType.Update],
        ['local', 'r-delete', OpType.Update],
      ]);
    });

    it('still answers the older edit with a local delete', async () => {
      mockStore.select.and.returnValue(of(undefined));
      const deleteOnB = {
        ...deleteOnA,
        id: 'l-delete',
        clientId: 'clientB',
        vectorClock: { clientB: 1 },
        timestamp: 2000,
      };

      expect(await resolve([deleteOnB])).toEqual([
        ['local', 'r-done', OpType.Delete],
        ['remote', 'r-delete', undefined],
      ]);
    });
  });

  it('keeps one field patch per entity when a local field won', async () => {
    // B's rename is the newest write of the title, so it is re-sent; A's done
    // toggle applies as itself.
    const lateRenameOnB = edit(
      { title: 'B title' },
      {
        id: 'l-late-title',
        clientId: 'clientB',
        vectorClock: { clientB: 1 },
        timestamp: 4000,
      },
    );

    const { lwwResolutions, mergedResolutions } = await service._resolveConflictsWithLWW(
      conflictsOf([lateRenameOnB], [doneOnA, renameOnA]),
    );

    expect(lwwResolutions).toEqual([]);
    expect(mergedResolutions.length).toBe(1);
    expect(
      mergedResolutions[0].mergedOps.map((op) => extractActionPayload(op.payload)),
    ).toEqual([{ title: 'B title', id: 'task-1' }]);
  });
});

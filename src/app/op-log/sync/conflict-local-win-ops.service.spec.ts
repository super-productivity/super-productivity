import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { Store } from '@ngrx/store';
import {
  planLwwConflictResolutions,
  type LwwConflictResolutionPlan,
} from '@sp/sync-core';
import { ConflictLocalWinOpsService } from './conflict-local-win-ops.service';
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
import { LWW_PLANNING_OPTIONS } from './conflict-resolution.util';

describe('ConflictLocalWinOpsService', () => {
  let service: ConflictLocalWinOpsService;
  let mockStore: jasmine.SpyObj<Store>;

  const taskOp = (over: Partial<Operation>): Operation => ({
    id: `op-${Math.random().toString(36).slice(2)}`,
    clientId: 'clientA',
    actionType: ActionType.TASK_SHARED_UPDATE,
    opType: OpType.Update,
    entityType: 'TASK',
    entityId: 'task-1',
    payload: { task: { id: 'task-1', changes: {} } },
    vectorClock: { clientA: 1 },
    timestamp: 1000,
    schemaVersion: 1,
    ...over,
  });
  const edit = (
    changes: Record<string, unknown>,
    over: Partial<Operation> = {},
  ): Operation => taskOp({ payload: { task: { id: 'task-1', changes } }, ...over });

  /** One conflict per remote op, sharing the local ops, as detection emits them. */
  const plansOf = (
    localOps: Operation[],
    remoteOps: Operation[],
  ): LwwConflictResolutionPlan<EntityConflict>[] =>
    planLwwConflictResolutions<Operation, EntityConflict>(
      remoteOps.map((remoteOp) => ({
        entityType: 'TASK',
        entityId: 'task-1',
        localOps,
        remoteOps: [remoteOp],
      })),
      LWW_PLANNING_OPTIONS,
    );

  beforeEach(() => {
    mockStore = jasmine.createSpyObj('Store', ['select']);
    mockStore.select.and.returnValue(of(undefined));
    const mockOpLogStore = jasmine.createSpyObj('OperationLogStoreService', [
      'getOpById',
    ]);
    mockOpLogStore.getOpById.and.resolveTo(undefined);

    TestBed.configureTestingModule({
      providers: [
        ConflictLocalWinOpsService,
        { provide: Store, useValue: mockStore },
        { provide: OperationLogStoreService, useValue: mockOpLogStore },
        {
          provide: CLIENT_ID_PROVIDER,
          useValue: { loadClientId: () => Promise.resolve('clientB') },
        },
        { provide: ENTITY_REGISTRY, useValue: buildEntityRegistry() },
      ],
    });
    service = TestBed.inject(ConflictLocalWinOpsService);
  });

  describe('_tryCreateFieldPatch', () => {
    // #12367, on B: A marked the task done (1000), B renamed it (2000), A
    // renamed it again (3000). A's done toggle is older than B's rename, and
    // A's rename beats it on the only field B wrote.
    const doneOnA = edit({ isDone: true }, { id: 'r-done', timestamp: 1000 });
    const renameOnB = edit(
      { title: 'B title' },
      {
        id: 'l-title',
        clientId: 'clientB',
        vectorClock: { clientB: 1 },
        timestamp: 2000,
      },
    );
    const renameOnA = edit(
      { title: 'A title' },
      { id: 'r-title', vectorClock: { clientA: 2 }, timestamp: 3000 },
    );

    it('resolves the entity by one plan when no local field won, though its conflicts disagree (#12367)', async () => {
      mockStore.select.and.returnValue(of({ id: 'task-1', title: 'B title' }));
      const plans = plansOf([renameOnB], [doneOnA, renameOnA]);
      // Alone, the done toggle's conflict keeps the local side.
      expect(plans.map((plan) => plan.winner)).toEqual(['local', 'remote']);

      const together = await service._tryCreateFieldPatch(plans, []);

      expect(together?.kind).toBe('whole-entity');
      if (together?.kind !== 'whole-entity') return;
      expect(together.plan.winner).toBe('remote');
      expect(together.plan.localWinOperationKind).toBeUndefined();
      expect(together.plan.conflict.localOps.map((op) => op.id)).toEqual(['l-title']);
      expect(together.plan.conflict.remoteOps.map((op) => op.id)).toEqual([
        'r-done',
        'r-title',
      ]);
    });

    it('still patches the local fields that won when the other device resolves first', async () => {
      // The same crossing on A: both of its ops beat B's rename on their fields.
      mockStore.select.and.returnValue(
        of({ id: 'task-1', title: 'A title', isDone: true }),
      );
      const plans = planLwwConflictResolutions<Operation, EntityConflict>(
        [
          {
            entityType: 'TASK',
            entityId: 'task-1',
            localOps: [doneOnA, renameOnA],
            remoteOps: [renameOnB],
          },
        ],
        LWW_PLANNING_OPTIONS,
      );

      const together = await service._tryCreateFieldPatch(plans, []);

      expect(together?.kind).toBe('field-patch');
      if (together?.kind !== 'field-patch') return;
      expect(
        together.merged.mergedOps.map((op) => extractActionPayload(op.payload)),
      ).toEqual([
        { isDone: true, doneOn: 1000, id: 'task-1' },
        { title: 'A title', id: 'task-1' },
      ]);
      expect(together.merged.mergedOps.map((op) => op.timestamp)).toEqual([1000, 3000]);
    });

    it('resolves a type without a recreate fallback by one plan too when no local field won', async () => {
      // A NOTE never gets a patch (decision 4), but the one plan re-sends no
      // partial entity, so A's older pin still applies under A's later edit.
      mockStore.select.and.returnValue(of({ id: 'note-1', content: 'B' }));
      const note = (
        changes: Record<string, unknown>,
        over: Partial<Operation>,
      ): Operation =>
        taskOp({
          actionType: ActionType.NOTE_UPDATE,
          entityType: 'NOTE',
          entityId: 'note-1',
          payload: { note: { id: 'note-1', changes } },
          ...over,
        });
      const pinOnA = note({ isPinnedToToday: true }, { id: 'r-pin', timestamp: 1000 });
      const editOnB = note(
        { content: 'B' },
        {
          id: 'l-content',
          clientId: 'clientB',
          vectorClock: { clientB: 1 },
          timestamp: 2000,
        },
      );
      const editOnA = note(
        { content: 'A' },
        { id: 'r-content', vectorClock: { clientA: 2 }, timestamp: 3000 },
      );
      const plans = planLwwConflictResolutions<Operation, EntityConflict>(
        [pinOnA, editOnA].map((remoteOp) => ({
          entityType: 'NOTE',
          entityId: 'note-1',
          localOps: [editOnB],
          remoteOps: [remoteOp],
        })),
        LWW_PLANNING_OPTIONS,
      );
      expect(plans.map((plan) => plan.winner)).toEqual(['local', 'remote']);

      const together = await service._tryCreateFieldPatch(plans, []);

      expect(together?.kind).toBe('whole-entity');
      if (together?.kind !== 'whole-entity') return;
      expect(together.plan.winner).toBe('remote');
      expect(together.plan.conflict.remoteOps.map((op) => op.id)).toEqual([
        'r-pin',
        'r-content',
      ]);
    });

    it('leaves an entity the field patch cannot read to one plan per conflict', async () => {
      // A delete is never read per field, so the conflicts keep their own plans.
      mockStore.select.and.returnValue(of({ id: 'task-1', title: 'B title' }));
      const deleteOnA = taskOp({
        id: 'r-delete',
        actionType: ActionType.TASK_SHARED_DELETE,
        opType: OpType.Delete,
        payload: { task: { id: 'task-1' } },
        vectorClock: { clientA: 2 },
        timestamp: 3000,
      });

      const together = await service._tryCreateFieldPatch(
        plansOf([renameOnB], [doneOnA, deleteOnA]),
        [],
      );

      expect(together).toBeUndefined();
    });
  });
});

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
  LwwUpdatePayload,
  Operation,
  OperationLogEntry,
  OpType,
} from '../core/operation.types';
import { LWW_PLANNING_OPTIONS } from './conflict-resolution.util';

describe('ConflictLocalWinOpsService', () => {
  let service: ConflictLocalWinOpsService;
  let mockStore: jasmine.SpyObj<Store>;
  let mockOpLogStore: jasmine.SpyObj<OperationLogStoreService>;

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
    mockOpLogStore = jasmine.createSpyObj('OperationLogStoreService', ['getOpById']);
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

    it('keeps independent edits in a promotion that replaces an older appointment', async () => {
      const task = { id: 'task-1', parentId: 'parent', tagIds: [], title: 'Old' };
      const promotion = taskOp({
        ...renameOnB,
        id: 'l-promote',
        actionType: ActionType.TASK_SHARED_CONVERT_TO_MAIN,
        timestamp: 5000,
        payload: { task, parentTagIds: [], isPlanForToday: true, today: '2026-12-29' },
      });
      const schedule = taskOp({
        actionType: ActionType.TASK_SHARED_SCHEDULE_WITH_TIME,
        timestamp: 4000,
        payload: { task, dueWithTime: 9000, remindAt: 8500 },
      });
      mockStore.select.and.returnValue(
        of({ ...task, title: 'B title', dueDay: '2026-12-29' }),
      );
      const notes = edit({ notes: 'B notes' }, { clientId: 'clientB', timestamp: 6000 });
      // A's last rename wins the entity, but B chose the later plan.
      const lastRename = edit(
        { title: 'Newest title' },
        { id: 'r-new', timestamp: 7000 },
      );
      const plans = plansOf(
        [renameOnB, promotion, notes],
        [doneOnA, renameOnA, schedule, lastRename],
      );
      const resolved = await service._tryCreateFieldPatch(plans, []);
      expect(resolved?.kind).toBe('field-patch');
      if (resolved?.kind !== 'field-patch') return;
      const [row] = resolved.merged.mergedOps;
      expect(row.timestamp).toBe(6000);
      expect((row.payload as LwwUpdatePayload).lwwUpdateMode).toBe('replace');
      expect(extractActionPayload(row.payload)).toEqual({
        id: 'task-1',
        tagIds: [],
        title: 'Newest title',
        notes: 'B notes',
        isDone: true,
        doneOn: 1000,
        dueDay: '2026-12-29',
      });
      const delta = taskOp({ actionType: ActionType.TIME_TRACKING_SYNC_TIME_SPENT });
      expect(await service._tryCreateFieldPatch(plans, [delta])).toBeUndefined();
    });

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

    describe('a counter that both devices created', () => {
      const counterOp = (
        over: Partial<Operation>,
        actionPayload: Record<string, unknown>,
      ): Operation =>
        taskOp({
          actionType: ActionType.COUNTER_ADD,
          opType: OpType.Create,
          entityType: 'SIMPLE_COUNTER',
          entityId: 'commits',
          payload: { actionPayload, entityChanges: [] },
          ...over,
        });
      const local = { id: 'commits', title: 'commits', countOnDay: { day1: 1, day2: 2 } };
      const createOnB = counterOp(
        { id: 'l-create', clientId: 'clientB', vectorClock: { clientB: 1 } },
        { simpleCounter: local },
      );
      const createOnA = counterOp(
        { id: 'r-create', vectorClock: { clientA: 3 }, timestamp: 3000 },
        { simpleCounter: { ...local, countOnDay: { day1: 4 } } },
      );
      const orderOnC = counterOp(
        {
          id: 'r-order',
          clientId: 'clientC',
          actionType: ActionType.COUNTER_UPDATE_ORDER,
          opType: OpType.Move,
          entityId: 'other',
          entityIds: ['other', 'commits'],
          vectorClock: { clientC: 7 },
        },
        { ids: ['other', 'commits'] },
      );
      const resolve = (): ReturnType<typeof service._tryCreateFieldPatch> =>
        service._tryCreateFieldPatch(
          planLwwConflictResolutions<Operation, EntityConflict>(
            [
              {
                entityType: 'SIMPLE_COUNTER',
                entityId: 'commits',
                localOps: [createOnB],
                remoteOps: [createOnA],
              },
            ],
            LWW_PLANNING_OPTIONS,
          ),
          [orderOnC],
        );

      beforeEach(() => mockStore.select.and.returnValue(of(local)));

      it('re-sends one patch that dominates both sides and an order beside them', async () => {
        const together = await resolve();

        expect(together?.kind).toBe('field-patch');
        if (together?.kind !== 'field-patch') return;
        const [row, ...others] = together.merged.mergedOps;
        expect(others).toEqual([]);
        expect(extractActionPayload(row.payload)['countOnDay']).toEqual({
          day1: 4,
          day2: 2,
        });
        expect((row.payload as LwwUpdatePayload).lwwUpdateMode).toBe('patch');
        expect(row.vectorClock).toEqual({ clientA: 3, clientB: 2, clientC: 7 });
        expect(row.timestamp).toBe(3000);
      });

      it('sends nothing when the local side is already synced', async () => {
        mockOpLogStore.getOpById.and.resolveTo({ syncedAt: 1 } as OperationLogEntry);

        expect(await resolve()).toBeUndefined();
      });
    });
  });
});

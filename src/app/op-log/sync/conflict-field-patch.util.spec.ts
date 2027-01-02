import {
  aggregateEntityConflict,
  buildSurvivingFieldPatches,
  fieldPatchGroups,
  isFieldPatchEligible,
  keptLocalTimeDeltas,
  localWinningFieldGroups,
  mergedSnapshotState,
  promotionSnapshotGroups,
  supersededPatchFields,
  survivingLocalFields,
  timeDeltasSurvivingLww,
  timeDeltasSurvivingRemoteWins,
} from './conflict-field-patch.util';
import {
  ActionType,
  EntityConflict,
  EntityType,
  OpType,
  Operation,
} from '../core/operation.types';

const op = (over: Partial<Operation> = {}): Operation => ({
  id: 'op-1',
  actionType: '[Task Shared] updateTask' as ActionType,
  opType: OpType.Update,
  entityType: 'TASK' as EntityType,
  entityId: 'task-1',
  payload: { actionPayload: { task: { id: 'task-1', changes: {} } }, entityChanges: [] },
  clientId: 'A',
  vectorClock: { A: 1 },
  timestamp: 1000,
  schemaVersion: 1,
  ...over,
});

const edit = (
  changes: Record<string, unknown>,
  over: Partial<Operation> = {},
): Operation =>
  op({
    payload: {
      actionPayload: { task: { id: 'task-1', changes } },
      entityChanges: [],
    },
    ...over,
  });

const delta = (over: Partial<Operation> = {}): Operation =>
  op({
    id: 'delta',
    actionType: ActionType.TIME_TRACKING_SYNC_TIME_SPENT,
    payload: {
      actionPayload: { taskId: 'task-1', date: '2026-01-01', duration: 1000 },
      entityChanges: [],
    },
    ...over,
  });

const sides = (
  localOps: Operation[],
  remoteOps: Operation[],
): {
  localOps: Operation[];
  remoteOps: Operation[];
  payloadKey: string;
  entityId: string;
} => ({
  localOps,
  remoteOps,
  payloadKey: 'task',
  entityId: 'task-1',
});

describe('conflict-field-patch.util', () => {
  // #10958: a repeat-config crossing goes out as ONE full replace snapshot.
  describe('mergedSnapshotState (#10958)', () => {
    const base = {
      id: 'cfg-1',
      title: 'Daily',
      skipOverdue: false,
      lastTaskCreationDay: '2026-06-15',
      tagIds: ['t0'],
      startTime: '09:00',
    };
    const cfgEdit = (
      changes: Record<string, unknown>,
      clientId: string,
      timestamp: number,
      clearedFields?: string[],
    ): Operation =>
      op({
        id: `${clientId}${timestamp}`,
        clientId,
        timestamp,
        actionType: '[TaskRepeatCfg] Update TaskRepeatCfg' as ActionType,
        entityType: 'TASK_REPEAT_CFG' as EntityType,
        entityId: 'cfg-1',
        payload: {
          actionPayload: {
            taskRepeatCfg: { id: 'cfg-1', changes },
            ...(clearedFields ? { clearedFields } : {}),
          },
          entityChanges: [],
        },
      });
    const cfgSides = (
      localOps: Operation[],
      remoteOps: Operation[],
    ): ReturnType<typeof sides> => ({
      localOps,
      remoteOps,
      payloadKey: 'taskRepeatCfg',
      entityId: 'cfg-1',
    });
    const resolve = (
      current: Record<string, unknown>,
      localOps: Operation[],
      remoteOps: Operation[],
    ): Record<string, unknown> | undefined => {
      const s = cfgSides(localOps, remoteOps);
      return mergedSnapshotState(current, s, localWinningFieldGroups(s));
    };

    const skip = cfgEdit({ skipOverdue: true }, 'A', 1000);
    const generation = cfgEdit({ lastTaskCreationDay: '2026-06-16' }, 'B', 2000);

    it('builds the same merged config on whichever device resolves', () => {
      const onA = resolve({ ...base, skipOverdue: true }, [skip], [generation]);
      const onB = resolve(
        { ...base, lastTaskCreationDay: '2026-06-16' },
        [generation],
        [skip],
      );
      const expected = { ...base, skipOverdue: true, lastTaskCreationDay: '2026-06-16' };
      expect(onA).toEqual(expected);
      expect(onB).toEqual(expected);
    });

    it('gives a field both sides wrote, arrays included, to its newer write', () => {
      const local = cfgEdit({ skipOverdue: true, tagIds: ['local'] }, 'A', 1000);
      const remote = cfgEdit({ tagIds: ['remote'] }, 'B', 2000);
      expect(
        resolve({ ...base, skipOverdue: true, tagIds: ['local'] }, [local], [remote]),
      ).toEqual({ ...base, skipOverdue: true, tagIds: ['remote'] });
      // Reverse timestamps: the local array wins whole.
      const newerLocal = cfgEdit({ tagIds: ['local'] }, 'A', 3000);
      expect(
        resolve({ ...base, tagIds: ['local'] }, [newerLocal], [remote])?.['tagIds'],
      ).toEqual(['local']);
    });

    it('leaves a field out that either side cleared, on the wire or not', () => {
      const remoteClear = cfgEdit({}, 'B', 2000, ['startTime']);
      const merged = resolve({ ...base, skipOverdue: true }, [skip], [remoteClear]);
      expect(merged).toEqual({
        id: 'cfg-1',
        title: 'Daily',
        skipOverdue: true,
        lastTaskCreationDay: '2026-06-15',
        tagIds: ['t0'],
      });
      expect('startTime' in merged!).toBe(false);
      const localClear = cfgEdit({ startTime: undefined }, 'A', 3000);
      const rest: Record<string, unknown> = { ...base };
      delete rest['startTime'];
      expect(resolve(rest, [localClear], [generation])).toEqual({
        ...rest,
        lastTaskCreationDay: '2026-06-16',
      });
    });

    // #11694: the detach writes the skipped dates as a field update.
    describe('a skipped date (#11694)', () => {
      const withSkip = { ...base, deletedInstanceDates: ['2026-06-16'] };
      const ruleFields = {
        quickSetting: 'MONDAY_TO_FRIDAY',
        repeatCycle: 'WEEKLY',
        saturday: false,
      };

      for (const [name, remoteChanges] of [
        ['a rule edit', ruleFields],
        ['the creation cursor', { lastTaskCreationDay: '2026-06-16' }],
      ] as const) {
        for (const skipTime of [1000, 3000]) {
          it(`keeps both beside ${name}, skip written at ${skipTime} (either device resolving)`, () => {
            const skipOp = cfgEdit(
              { deletedInstanceDates: ['2026-06-16'] },
              'A',
              skipTime,
            );
            const other = cfgEdit(remoteChanges, 'B', 2000);
            const expected = { ...withSkip, ...remoteChanges };
            expect(resolve(withSkip, [skipOp], [other])).toEqual(expected);
            expect(resolve({ ...base, ...remoteChanges }, [other], [skipOp])).toEqual(
              expected,
            );
          });
        }
      }

      it('keeps only the later list when two devices skip different dates', () => {
        const a = cfgEdit({ deletedInstanceDates: ['2026-06-16'] }, 'A', 1000);
        const b = cfgEdit({ deletedInstanceDates: ['2026-06-17'] }, 'B', 2000);
        // Accepted residual: the list travels whole, so the earlier skip is lost.
        // The remote write is newer: no local field wins, whole-entity LWW applies it.
        expect(resolve(withSkip, [a], [b])).toBeUndefined();
        // The local write is newer: its list replaces the remote one.
        expect(resolve(withSkip, [b], [a])?.['deletedInstanceDates']).toEqual([
          '2026-06-17',
        ]);
      });
    });

    it('refuses a remote LWW row, whose values it may not read (decision 5)', () => {
      const row = op({
        id: 'row',
        clientId: 'B',
        timestamp: 500,
        actionType: '[TASK_REPEAT_CFG] LWW Update' as ActionType,
        entityType: 'TASK_REPEAT_CFG' as EntityType,
        entityId: 'cfg-1',
        payload: {
          actionPayload: { ...base, title: 'Renamed' },
          entityChanges: [],
          lwwUpdateMode: 'replace',
        },
      });
      expect(resolve({ ...base, skipOverdue: true }, [skip], [row])).toBeUndefined();
    });

    it('refuses when no local field won', () => {
      const s = cfgSides([skip], [cfgEdit({ skipOverdue: false }, 'B', 2000)]);
      expect(localWinningFieldGroups(s)).toEqual([]);
      expect(mergedSnapshotState(base, s, [])).toBeUndefined();
    });
  });

  describe('isFieldPatchEligible', () => {
    it('admits disjoint and overlapping readable edits', () => {
      expect(
        isFieldPatchEligible(sides([edit({ title: 'a' })], [edit({ notes: 'n' })])),
      ).toBeTrue();
      expect(
        isFieldPatchEligible(
          sides([edit({ title: 'a', isDone: true })], [edit({ title: 'b' })]),
        ),
      ).toBeTrue();
    });

    it('refuses deletes, multi-entity and opaque ops', () => {
      const remote = [edit({ title: 'b' })];
      expect(
        isFieldPatchEligible(sides([op({ opType: OpType.Delete })], remote)),
      ).toBeFalse();
      expect(
        isFieldPatchEligible(
          sides([edit({ title: 'a' }, { entityIds: ['task-1', 'task-2'] })], remote),
        ),
      ).toBeFalse();
      const opaque = op({
        payload: { actionPayload: { taskId: 'task-1', x: 1 }, entityChanges: [] },
      });
      expect(isFieldPatchEligible(sides([opaque], remote))).toBeFalse();
    });

    describe('a title shortcut (applyShortSyntax)', () => {
      const typed = (
        props: Record<string, unknown>,
        taskProps: Record<string, unknown> = {},
      ): Operation =>
        op({
          id: 'typed',
          timestamp: 2000,
          actionType: ActionType.TASK_SHARED_APPLY_SHORT_SYNTAX,
          payload: {
            actionPayload: {
              // the whole pre-edit task, never read as written fields
              task: {
                id: 'task-1',
                title: 'Old @tomorrow',
                isDone: false,
                timeSpent: 0,
                ...taskProps,
              },
              ...props,
            },
            entityChanges: [],
          },
        });
      const done = edit({ isDone: true }, { id: 'done', timestamp: 1000 });

      it('keeps a done state from the other device beside a typed day', () => {
        const local = [
          typed({ taskChanges: { title: 'Old' }, schedulingInfo: { day: '2026-12-23' } }),
        ];
        expect(isFieldPatchEligible(sides(local, [done]))).toBeTrue();
        expect(localWinningFieldGroups(sides(local, [done]))).toEqual([
          {
            timestamp: 2000,
            changes: { title: 'Old', dueDay: '2026-12-23', dueWithTime: undefined },
          },
        ]);
        const [group] = localWinningFieldGroups(sides([done], local));
        expect(group.changes['isDone']).toBe(true);
        expect('title' in group.changes).toBeFalse();
      });

      it('carries the reminder a typed day clears', () => {
        const local = [
          typed(
            { taskChanges: { title: 'Old' }, schedulingInfo: { day: '2026-12-23' } },
            { dueWithTime: 9000, remindAt: 8000 },
          ),
        ];
        expect(isFieldPatchEligible(sides(local, [done]))).toBeTrue();
        const [group] = localWinningFieldGroups(sides(local, [done]));
        expect('remindAt' in group.changes).toBeTrue();
        expect(group.changes['remindAt']).toBeUndefined();
      });

      it('carries the date and the reminder that "@none" clears', () => {
        const taskChanges = { title: 'Old', dueWithTime: null, dueDay: null };
        const local = [typed({ taskChanges }, { dueWithTime: 9000, remindAt: 8000 })];
        expect(isFieldPatchEligible(sides(local, [done]))).toBeTrue();
        expect(localWinningFieldGroups(sides(local, [done]))).toEqual([
          {
            timestamp: 2000,
            changes: {
              title: 'Old',
              dueDay: undefined,
              dueWithTime: undefined,
              remindAt: undefined,
            },
          },
        ]);

        const withoutReminder = [typed({ taskChanges }, { dueDay: '2026-12-23' })];
        const [group] = localWinningFieldGroups(sides(withoutReminder, [done]));
        expect('remindAt' in group.changes).toBeFalse();
      });

      it('leaves "@none" over a time set on the other device to the whole task', () => {
        const local = [
          typed(
            { taskChanges: { title: 'Old', dueWithTime: null, dueDay: null } },
            { dueDay: '2026-12-23' },
          ),
        ];
        const scheduled = edit(
          { dueWithTime: 9000, dueDay: null, remindAt: 8000 },
          { id: 'scheduled', timestamp: 1000 },
        );
        expect(isFieldPatchEligible(sides(local, [scheduled]))).toBeFalse();
      });

      it('carries the reminder a typed time without one clears', () => {
        const local = [
          typed(
            { taskChanges: { title: 'Old' }, schedulingInfo: { dueWithTime: 7000 } },
            { dueWithTime: 9000, remindAt: 8000 },
          ),
        ];
        const [group] = localWinningFieldGroups(sides(local, [done]));
        expect(group.changes['dueWithTime']).toBe(7000);
        expect('remindAt' in group.changes).toBeTrue();
        expect(group.changes['remindAt']).toBeUndefined();
      });

      it('names no reminder for a typed time on a task that has none', () => {
        const local = [
          typed({ taskChanges: { title: 'Old' }, schedulingInfo: { dueWithTime: 7000 } }),
        ];
        const [group] = localWinningFieldGroups(sides(local, [done]));
        expect(group.changes['dueWithTime']).toBe(7000);
        expect('remindAt' in group.changes).toBeFalse();
      });

      describe('a typed time without a reminder, crossing a schedule', () => {
        const typedPassedTime = (
          taskProps: Record<string, unknown> = {},
        ): Operation[] => [
          typed(
            { taskChanges: { title: 'Old' }, schedulingInfo: { dueWithTime: 7000 } },
            taskProps,
          ),
        ];
        const scheduled = (timestamp: number): Operation =>
          op({
            id: 'scheduled',
            timestamp,
            actionType: ActionType.TASK_SHARED_SCHEDULE_WITH_TIME,
            payload: {
              actionPayload: {
                task: { id: 'task-1' },
                dueWithTime: 9000,
                remindAt: 8000,
              },
              entityChanges: [],
            },
          });
        const hadReminder = { dueWithTime: 6000, remindAt: 5000 };

        it('leaves a newer time and its reminder alone', () => {
          const crossing = sides(typedPassedTime(hadReminder), [scheduled(3000)]);
          expect(isFieldPatchEligible(crossing)).toBeTrue();
          expect(localWinningFieldGroups(crossing)).toEqual([
            { timestamp: 2000, changes: { title: 'Old' } },
          ]);
        });

        it('takes the whole task over an older time, so that its reminder goes', () => {
          const crossing = sides(typedPassedTime(hadReminder), [scheduled(1000)]);
          expect(isFieldPatchEligible(crossing)).toBeFalse();
        });
      });

      it('keeps a typed estimate beside a newer time for a task without a reminder', () => {
        const local = [
          typed({
            taskChanges: { title: 'Old', timeEstimate: 5 },
            schedulingInfo: { day: '2026-12-23' },
          }),
        ];
        const newerTime = edit({ dueWithTime: 9000 }, { timestamp: 3000 });
        expect(isFieldPatchEligible(sides(local, [newerTime]))).toBeTrue();
        const [group] = localWinningFieldGroups(sides(local, [newerTime]));
        expect(group.changes['timeEstimate']).toBe(5);
        expect('dueWithTime' in group.changes).toBeFalse();
      });

      it('reads a typed time, project, tag and estimate as the fields they write', () => {
        const local = [
          typed({
            taskChanges: { tagIds: ['t1'], timeEstimate: 5, notes: undefined },
            targetProjectId: 'P-new',
            schedulingInfo: { dueWithTime: 9000, remindAt: 8000 },
          }),
        ];
        expect(localWinningFieldGroups(sides(local, [done]))).toEqual([
          {
            timestamp: 2000,
            changes: {
              tagIds: ['t1'],
              timeEstimate: 5,
              projectId: 'P-new',
              dueWithTime: 9000,
              dueDay: undefined,
              remindAt: 8000,
            },
          },
        ]);
      });

      it('carries the reminder a typed deadline clears', () => {
        const local = [
          typed({ taskChanges: { deadlineDay: '2026-12-25', deadlineWithTime: null } }),
        ];
        const [group] = localWinningFieldGroups(sides(local, [done]));
        expect(group.changes).toEqual({
          deadlineDay: '2026-12-25',
          deadlineWithTime: null,
          deadlineRemindAt: undefined,
        });
        expect('deadlineRemindAt' in group.changes).toBeTrue();
      });

      it('stays opaque where the payload does not name every written field', () => {
        for (const props of [
          { taskChanges: { timeSpentOnDay: { ['2026-12-22']: 5 } } },
          { taskChanges: { deadlineDay: '2026-12-22' }, autoPlanToday: '2026-12-22' },
          { taskChanges: {} },
          { task: { id: 'task-2' }, taskChanges: { title: 'x' } },
        ]) {
          expect(isFieldPatchEligible(sides([typed(props)], [done]))).toBeFalse();
        }
      });
    });

    describe('a promoted subtask (convertToMainTask)', () => {
      const promote = (
        props: Record<string, unknown> = {},
        task: Record<string, unknown> = {},
      ): Operation =>
        op({
          id: 'promote',
          timestamp: 2000,
          actionType: ActionType.TASK_SHARED_CONVERT_TO_MAIN,
          payload: {
            actionPayload: {
              // the whole subtask before the promotion, never read as written fields
              task: {
                id: 'task-1',
                title: 'Old',
                isDone: false,
                parentId: 'P',
                tagIds: [],
                ...task,
              },
              parentTagIds: ['t1', 'TODAY'],
              isPlanForToday: false,
              today: '2026-12-23',
              modified: 2000,
              ...props,
            },
            entityChanges: [],
          },
        });
      const done = edit({ isDone: true }, { id: 'done', timestamp: 1000 });
      const promotedChanges = (promotion: Operation): Record<string, unknown> =>
        localWinningFieldGroups(sides([promotion], [done]))[0].changes;

      it('keeps a rename and a done state from the other device', () => {
        const renamed = edit({ title: 'New' }, { id: 'renamed', timestamp: 3000 });
        for (const promotion of [promote(), promote({ isPlanForToday: true })]) {
          for (const other of [done, renamed]) {
            expect(isFieldPatchEligible(sides([promotion], [other]))).toBeTrue();
            expect(isFieldPatchEligible(sides([other], [promotion]))).toBeTrue();
          }
        }
        expect(localWinningFieldGroups(sides([promote()], [renamed]))).toEqual([
          { timestamp: 2000, changes: { parentId: undefined, tagIds: ['t1'] } },
        ]);
        expect(
          localWinningFieldGroups(sides([renamed], [promote()]))[0].changes['title'],
        ).toBe('New');
      });

      it('keeps the own tags of a tagged subtask', () => {
        expect(promotedChanges(promote({}, { tagIds: ['own'] }))).toEqual({
          parentId: undefined,
          tagIds: ['own'],
        });
      });

      it('plans for today unless the subtask has a time', () => {
        const plan = { isPlanForToday: true };
        const promotion = { parentId: undefined, tagIds: ['t1'] };
        expect(promotedChanges(promote(plan))).toEqual({
          ...promotion,
          dueDay: '2026-12-23',
        });
        expect(promotedChanges(promote(plan, { dueWithTime: 9, remindAt: 8 }))).toEqual(
          promotion,
        );
      });

      it('keeps an untimed promotion readable after rejection or a winning tag edit', () => {
        const promotion = promote({ isPlanForToday: true });
        const entityType = 'TASK' as EntityType;
        expect(supersededPatchFields([promotion], entityType, 'task', 'task-1')).toEqual([
          'parentId',
          'tagIds',
          'dueDay',
        ]);
        const tagged = edit({ tagIds: ['new'] }, { id: 'tagged', timestamp: 3000 });
        expect(
          survivingLocalFields(
            {
              entityType,
              entityId: 'task-1',
              localOps: [promotion],
              remoteOps: [tagged],
            },
            { tagIds: ['new'], dueDay: '2026-12-23' },
            'task',
          ),
        ).toEqual({ parentId: undefined, dueDay: '2026-12-23' });
      });

      it('reads a drop on the done and on the open list', () => {
        const renamed = edit({ title: 'New' }, { id: 'renamed', timestamp: 1000 });
        const changesOf = (props: Record<string, unknown>): Record<string, unknown> =>
          localWinningFieldGroups(sides([promote(props)], [renamed]))[0].changes;
        expect(changesOf({ isDone: true, doneOn: 1900 })).toEqual({
          parentId: undefined,
          tagIds: ['t1'],
          dueDay: '2026-12-23',
          isDone: true,
          doneOn: 1900,
          dueWithTime: undefined,
        });
        expect(changesOf({ isDone: false })).toEqual({
          parentId: undefined,
          tagIds: ['t1'],
          isDone: false,
          doneOn: undefined,
        });
      });

      describe('planned for today beside an appointment from the other device', () => {
        const task = { id: 'task-1' };
        const promotion = promote({ isPlanForToday: true });
        const appointment = (timestamp: number): Operation =>
          op({
            actionType: ActionType.TASK_SHARED_SCHEDULE_WITH_TIME,
            timestamp,
            payload: { task, dueWithTime: 5000, remindAt: 4000 },
          });
        const typedAppointment = (taskChanges: Record<string, unknown>): Operation =>
          op({
            actionType: ActionType.TASK_SHARED_APPLY_SHORT_SYNTAX,
            timestamp: 1000,
            payload: { task, taskChanges, schedulingInfo: { dueWithTime: 5000 } },
          });
        const plannedForToday = {
          timestamp: 2000,
          changes: {
            parentId: undefined,
            tagIds: ['t1'],
            dueDay: '2026-12-23',
            dueWithTime: undefined,
            remindAt: undefined,
          },
        };

        it('re-sends only a later appointment, so the promotion stays', () => {
          expect(fieldPatchGroups(sides([appointment(3000)], [promotion]))).toEqual([
            {
              timestamp: 3000,
              changes: { dueWithTime: 5000, remindAt: 4000, dueDay: undefined },
            },
          ]);
        });

        it('clears an older appointment with a snapshot that keeps the other edits', () => {
          const older = appointment(1000);
          expect(fieldPatchGroups(sides([promotion], [done, older]))).toBeUndefined();
          expect(promotionSnapshotGroups(sides([promotion], [done, older]))).toEqual([
            plannedForToday,
          ]);
          expect(
            promotionSnapshotGroups(
              sides([promotion], [done, typedAppointment({ title: 'Call' })]),
            ),
          ).toEqual([plannedForToday]);
        });

        it('needs no such snapshot, or cannot build one', () => {
          for (const remoteOps of [
            [appointment(1000)], // nothing to keep
            [done], // nothing to clear
            [done, appointment(3000)], // the appointment is newer
            [done, typedAppointment({ tagIds: ['t2'] })],
            [edit({ tagIds: ['t2'] }), appointment(1000)],
            [edit({ dueDay: '2026-12-30' }), appointment(1000)],
            [delta(), appointment(1000)],
          ]) {
            expect(
              promotionSnapshotGroups(sides([promotion], remoteOps)),
            ).toBeUndefined();
          }
        });
      });

      it('does not admit an overlapping schedule beside a drop onto Done alone', () => {
        const schedule = op({
          actionType: ActionType.TASK_SHARED_SCHEDULE_WITH_TIME,
          timestamp: 3000,
          payload: { task: { id: 'task-1' }, dueWithTime: 5000, remindAt: 4000 },
        });
        const dropped = promote({ isDone: true, doneOn: 2000 });
        expect(isFieldPatchEligible(sides([schedule], [dropped]))).toBeFalse();
      });

      it('refuses beside a tag write, as the reducer keeps stored tags', () => {
        const tagged = edit({ tagIds: ['t2'] }, { id: 'tagged', timestamp: 1000 });
        expect(isFieldPatchEligible(sides([promote()], [tagged]))).toBeFalse();
        expect(isFieldPatchEligible(sides([tagged], [promote()]))).toBeFalse();
      });

      it('keeps whole-entity LWW where the payload does not name every written field', () => {
        for (const promotion of [
          promote({ parentTagIds: undefined }),
          promote({}, { tagIds: undefined }),
          promote({ isPlanForToday: true, today: undefined }),
          promote({ isDone: true }),
          promote({}, { id: 'task-2' }),
        ]) {
          expect(isFieldPatchEligible(sides([promotion], [done]))).toBeFalse();
        }
      });
    });

    describe('a project move (#11685)', () => {
      // Its payload is the full PRE-move task plus the target project.
      const move = (target: string, over: Partial<Operation> = {}): Operation =>
        op({
          actionType: ActionType.TASK_SHARED_MOVE_TO_PROJECT,
          payload: {
            actionPayload: {
              task: { id: 'task-1', projectId: 'P-old', title: 'old', subTasks: [] },
              targetProjectId: target,
            },
            entityChanges: [],
          },
          ...over,
        });

      it('is read as a write of projectId only, never as its pre-move task', () => {
        const local = [move('P-new', { id: 'move', timestamp: 2000 })];
        const rename = edit({ title: 'renamed' }, { id: 'rename', timestamp: 3000 });
        expect(isFieldPatchEligible(sides(local, [rename]))).toBeTrue();
        // The later rename does not undo the move: the move is re-sent, and
        // neither the old title nor the old project travels with it.
        expect(localWinningFieldGroups(sides(local, [rename]))).toEqual([
          { timestamp: 2000, changes: { projectId: 'P-new' } },
        ]);
        // The device holding the rename re-sends only its title.
        expect(localWinningFieldGroups(sides([rename], local))).toEqual([
          { timestamp: 3000, changes: { title: 'renamed' } },
        ]);
      });

      it('gives two concurrent moves to the newer one, keeping the other side`s fields', () => {
        const older = [
          edit({ notes: 'kept' }, { id: 'notes', timestamp: 1000 }),
          move('P-a', { id: 'a', timestamp: 2000 }),
        ];
        const newer = [move('P-b', { id: 'b', clientId: 'B', timestamp: 3000 })];
        expect(isFieldPatchEligible(sides(older, newer))).toBeTrue();
        expect(localWinningFieldGroups(sides(older, newer))).toEqual([
          { timestamp: 1000, changes: { notes: 'kept' } },
        ]);
        expect(localWinningFieldGroups(sides(newer, older))).toEqual([
          { timestamp: 3000, changes: { projectId: 'P-b' } },
        ]);
      });

      it('re-emits a server-rejected move as its projectId field', () => {
        expect(
          supersededPatchFields([move('P-new')], 'TASK' as EntityType, 'task', 'task-1'),
        ).toEqual(['projectId']);
      });

      it('stays opaque for another task, without a target, or as a multi-entity op', () => {
        const rename = [edit({ title: 'renamed' })];
        const noTarget = move('');
        const otherTask = move('P-new', {
          payload: {
            actionPayload: {
              task: { id: 'task-2', projectId: 'P-old' },
              targetProjectId: 'P-new',
            },
            entityChanges: [],
          },
        });
        const multi = move('P-new', { entityIds: ['task-1', 'task-2'] });
        for (const unreadable of [noTarget, otherTask, multi]) {
          expect(isFieldPatchEligible(sides([unreadable], rename))).toBeFalse();
        }
      });
    });

    it('refuses an overlap with a flat-snapshot op, read as fields it would write old values back', () => {
      const restore = op({
        actionType: '[Task Shared] restoreTask' as ActionType,
        payload: {
          actionPayload: {
            task: { id: 'task-1', projectId: 'P1', title: 't' },
            subTasks: [],
          },
          entityChanges: [],
        },
      });
      expect(isFieldPatchEligible(sides([restore], [edit({ title: 'b' })]))).toBeFalse();
      expect(
        supersededPatchFields([restore], 'TASK' as EntityType, 'task', 'task-1'),
      ).toBeUndefined();
    });

    it('refuses a side that changed only noise fields', () => {
      expect(
        isFieldPatchEligible(
          sides([edit({ modified: 5 })], [edit({ title: 'b', modified: 6 })]),
        ),
      ).toBeFalse();
    });

    it('admits a local time delta beside readable edits, but not a remote one', () => {
      expect(
        isFieldPatchEligible(
          sides([edit({ title: 'a' }), delta()], [edit({ title: 'b' })]),
        ),
      ).toBeTrue();
      expect(
        isFieldPatchEligible(
          sides([edit({ title: 'a' })], [edit({ title: 'b' }), delta()]),
        ),
      ).toBeFalse();
    });

    it('refuses a delta beside an absolute time write, and removeTimeSpent', () => {
      const day = '2026-01-01';
      const absolute = edit({ timeSpentOnDay: { [day]: 5 }, timeSpent: 5 });
      expect(
        isFieldPatchEligible(
          sides([edit({ title: 'a' }), delta()], [edit({ title: 'b' }), absolute]),
        ),
      ).toBeFalse();
      const remove = op({ actionType: ActionType.TASK_REMOVE_TIME_SPENT });
      expect(
        isFieldPatchEligible(
          sides([edit({ title: 'a' }), remove], [edit({ title: 'b' })]),
        ),
      ).toBeFalse();
    });

    it('refuses scheduling for a time beside a time write', () => {
      const schedule = op({
        actionType: ActionType.TASK_SHARED_RESCHEDULE_WITH_TIME,
        payload: {
          actionPayload: {
            task: { id: 'task-1', title: 'a', dueWithTime: 1, timeSpent: 0 },
            dueWithTime: 2,
          },
          entityChanges: [],
        },
      });
      const time = edit({ timeSpentOnDay: { ['2026-01-01']: 5 }, timeSpent: 5 });
      expect(isFieldPatchEligible(sides([schedule], [time]))).toBeFalse();
      expect(isFieldPatchEligible(sides([time], [schedule]))).toBeTrue();
    });

    it('refuses an overlapping patch that clears a reminder field', () => {
      const clear = edit({ title: 'a', reminderId: undefined });
      expect(isFieldPatchEligible(sides([clear], [edit({ title: 'b' })]))).toBeFalse();
      // The other side's value wins the shared field: nothing is cleared.
      expect(
        isFieldPatchEligible(
          sides(
            [edit({ title: 'a', dueWithTime: undefined })],
            [edit({ dueWithTime: 5 })],
          ),
        ),
      ).toBeTrue();
      // Today's disjoint merge already patched a clear: unchanged.
      expect(isFieldPatchEligible(sides([clear], [edit({ notes: 'n' })]))).toBeTrue();
    });
  });

  describe('localWinningFieldGroups', () => {
    const at = (
      changes: Record<string, unknown>,
      clientId: string,
      timestamp: number,
    ): Operation => edit(changes, { id: `${clientId}${timestamp}`, clientId, timestamp });

    it('re-sends only the local fields newer than every remote write, each at its own time', () => {
      // A: notes at 1, rename at 2. B: rename at 4 (#10422's shape).
      const local = [at({ notes: 'A' }, 'A', 1), at({ title: 'A' }, 'A', 2), delta()];
      expect(localWinningFieldGroups(sides(local, [at({ title: 'B' }, 'B', 4)]))).toEqual(
        [{ timestamp: 1, changes: { notes: 'A' } }],
      );
      // B resolving the same two sides re-sends only its rename.
      expect(localWinningFieldGroups(sides([at({ title: 'B' }, 'B', 4)], local))).toEqual(
        [{ timestamp: 4, changes: { title: 'B' } }],
      );
    });

    it('keeps a done beside a newer schedule, which carries the old task (#11184)', () => {
      const schedule = op({
        clientId: 'B',
        timestamp: 4,
        actionType: ActionType.TASK_SHARED_SCHEDULE_WITH_TIME,
        payload: {
          actionPayload: {
            task: { id: 'task-1', title: 'old', isDone: false, dueDay: '2026-01-01' },
            dueWithTime: 9,
            remindAt: 8,
          },
          entityChanges: [],
        },
      });
      const done = [at({ isDone: true, title: 'A' }, 'A', 1)];
      expect(localWinningFieldGroups(sides(done, [schedule]))).toEqual([
        { timestamp: 1, changes: jasmine.objectContaining({ isDone: true, title: 'A' }) },
      ]);
      // The scheduling device re-sends the new appointment, not the old task.
      expect(localWinningFieldGroups(sides([schedule], done))).toEqual([
        { timestamp: 4, changes: { dueWithTime: 9, remindAt: 8, dueDay: undefined } },
      ]);
    });

    it('wins a field per field, not per side', () => {
      // C's notes (3) beat A's re-sent notes (1), though B's rename (4) is newer.
      const remote = [at({ title: 'B' }, 'B', 4), at({ notes: 'A' }, 'A', 1)];
      expect(
        localWinningFieldGroups(sides([at({ notes: 'C' }, 'C', 3)], remote)),
      ).toEqual([{ timestamp: 3, changes: { notes: 'C' } }]);
    });

    it('breaks an exact tie by clientId, the same way on both devices', () => {
      const x = [at({ title: 'x' }, 'X', 5)];
      const y = [at({ title: 'y' }, 'Y', 5)];
      expect(localWinningFieldGroups(sides(x, y))).toEqual([]);
      expect(localWinningFieldGroups(sides(y, x))).toEqual([
        { timestamp: 5, changes: { title: 'y' } },
      ]);
    });

    it("counts a patch row's keys and a replace row's every field as written at its time", () => {
      const row = (mode: 'patch' | 'replace'): Operation =>
        op({
          id: `row-${mode}`,
          actionType: '[TASK] LWW Update' as ActionType,
          clientId: 'B',
          timestamp: 4,
          payload: {
            actionPayload: { id: 'task-1', title: 'B' },
            entityChanges: [],
            lwwUpdateMode: mode,
          },
        });
      const local = [at({ notes: 'C', title: 'C' }, 'C', 3)];
      expect(localWinningFieldGroups(sides(local, [row('patch')]))).toEqual([
        { timestamp: 3, changes: { notes: 'C' } },
      ]);
      expect(localWinningFieldGroups(sides(local, [row('replace')]))).toEqual([]);
      expect(isFieldPatchEligible(sides(local, [row('patch')]))).toBeTrue();
    });

    it("counts a patch row's cleared fields as written", () => {
      const clearingRow = op({
        id: 'row-clear',
        actionType: '[TASK] LWW Update' as ActionType,
        clientId: 'B',
        timestamp: 4,
        payload: {
          actionPayload: { id: 'task-1', title: 'B' },
          entityChanges: [],
          lwwUpdateMode: 'patch',
          clearedFields: ['notes'],
        },
      });
      expect(
        localWinningFieldGroups(sides([at({ notes: 'C' }, 'C', 3)], [clearingRow])),
      ).toEqual([]);
    });

    it('refuses a local time delta beside a row that may write time', () => {
      const rowOf = (
        mode: 'patch' | 'replace',
        fields: Record<string, unknown>,
      ): Operation =>
        op({
          id: `row-${mode}`,
          actionType: '[TASK] LWW Update' as ActionType,
          clientId: 'B',
          timestamp: 4,
          payload: {
            actionPayload: { id: 'task-1', ...fields },
            entityChanges: [],
            lwwUpdateMode: mode,
          },
        });
      const local = [at({ notes: 'C' }, 'C', 3), delta({ clientId: 'C' })];
      const titleRow = rowOf('patch', { title: 'B' });
      expect(isFieldPatchEligible(sides(local, [titleRow]))).toBeTrue();
      expect(
        isFieldPatchEligible(sides(local, [rowOf('patch', { timeSpent: 9 })])),
      ).toBeFalse();
      expect(
        isFieldPatchEligible(sides(local, [rowOf('replace', { title: 'B' })])),
      ).toBeFalse();
    });

    it('keeps whole-entity LWW for a pending local row, so rows never merge', () => {
      // Two file-based resolvers' re-sends meet as a local row vs a remote row.
      const rowOf = (clientId: string, fields: Record<string, unknown>): Operation =>
        op({
          id: `row-${clientId}`,
          actionType: '[TASK] LWW Update' as ActionType,
          clientId,
          timestamp: 4,
          payload: {
            actionPayload: { id: 'task-1', ...fields },
            entityChanges: [],
            lwwUpdateMode: 'patch',
          },
        });
      const localRow = rowOf('A', { notes: 'A' });
      expect(
        isFieldPatchEligible(sides([localRow], [rowOf('B', { title: 'B' })])),
      ).toBeFalse();
      expect(
        isFieldPatchEligible(sides([localRow], [at({ title: 'B' }, 'B', 4)])),
      ).toBeFalse();
    });

    it('carries the doneOn a done toggle derives', () => {
      expect(
        localWinningFieldGroups(
          sides([at({ isDone: true }, 'A', 7)], [at({ title: 'B' }, 'B', 4)]),
        ),
      ).toEqual([{ timestamp: 7, changes: { isDone: true, doneOn: 7 } }]);
    });
  });

  describe('aggregateEntityConflict', () => {
    it("joins an entity's conflicts, deduplicating ops by id", () => {
      const local = edit({ title: 'a' }, { id: 'l' });
      const r1 = edit({ title: 'b' }, { id: 'r1' });
      const r2 = edit({ notes: 'n' }, { id: 'r2' });
      const conflict = (remoteOps: Operation[]): EntityConflict => ({
        entityType: 'TASK' as EntityType,
        entityId: 'task-1',
        localOps: [local],
        remoteOps,
      });
      const joined = aggregateEntityConflict([conflict([r1]), conflict([r2])]);
      expect(joined.localOps).toEqual([local]);
      expect(joined.remoteOps).toEqual([r1, r2]);
    });
  });

  describe('keptLocalTimeDeltas', () => {
    const conflict: EntityConflict = {
      entityType: 'TASK' as EntityType,
      entityId: 'task-1',
      localOps: [edit({ title: 'a' }, { id: 'l' }), delta({ id: 'd' })],
      remoteOps: [
        edit({ title: 'b' }, { id: 'r1', vectorClock: { B: 1 } }),
        edit({ notes: 'n' }, { id: 'r2', vectorClock: { B: 2, C: 1 } }),
      ],
    };

    it('keeps only the local deltas', () => {
      const kept = keptLocalTimeDeltas([conflict]);
      expect([...kept.opIds]).toEqual(['d']);
      expect(kept.clockToDominate).toEqual({ B: 2, C: 1 });
    });
  });

  describe('timeDeltasSurvivingLww (#10378)', () => {
    const plan = (over: Partial<Operation> = {}): Operation =>
      op({
        actionType: ActionType.TASK_SHARED_PLAN_FOR_TODAY,
        entityId: undefined,
        entityIds: ['task-1'],
        payload: {
          actionPayload: { taskIds: ['task-1'], today: '2026-01-01' },
          entityChanges: [],
        },
        ...over,
      });
    const conflict = (localOps: Operation[], remoteOps: Operation[]): EntityConflict => ({
      entityType: 'TASK' as EntityType,
      entityId: 'task-1',
      localOps,
      remoteOps,
    });
    const tick = [
      plan({ id: 'plan', vectorClock: { A: 1 } }),
      delta({ id: 'd', vectorClock: { A: 2 } }),
    ];
    const remotePlan = plan({ id: 'remote-plan', clientId: 'B', vectorClock: { B: 1 } });
    const survivors = (winner: 'local' | 'remote', c: EntityConflict): EntityConflict[] =>
      timeDeltasSurvivingLww([{ conflict: c, winner }], 'task');

    it('keeps the local delta beside a winner that writes no time', () => {
      const [kept] = survivors('remote', conflict(tick, [remotePlan]));
      expect(kept.localOps.map((o) => o.id)).toEqual(['d']);
      const clocks = keptLocalTimeDeltas([kept]);
      expect([...clocks.opIds]).toEqual(['d']);
    });

    it('keeps the original delta beside a local non-time snapshot', () => {
      expect(survivors('local', conflict(tick, [remotePlan]))[0].localOps).toEqual([
        tick[1],
      ]);
    });

    it('rebases only the readable remote-win subset of kept deltas', () => {
      const c = conflict(tick, [remotePlan]);
      expect(
        timeDeltasSurvivingRemoteWins([{ conflict: c, winner: 'remote' }], 'task')[0]
          .localOps,
      ).toEqual([tick[1]]);
      expect(
        timeDeltasSurvivingRemoteWins([{ conflict: c, winner: 'local' }], 'task'),
      ).toEqual([]);
      // The broader protection still keeps this delta beside its local snapshot.
      expect(survivors('local', c)[0].localOps).toEqual([tick[1]]);
    });

    it('keeps an opaque timeless winner delta without admitting eager rebasing', () => {
      const row = op({
        id: 'row',
        clientId: 'B',
        vectorClock: { B: 1 },
        actionType: '[TASK] LWW Update' as ActionType,
        payload: {
          actionPayload: { id: 'task-1', title: 'B' },
          entityChanges: [],
          lwwUpdateMode: 'patch',
        },
      });
      const c = conflict(tick, [row]);
      expect(survivors('remote', c)[0].localOps).toEqual([tick[1]]);
      expect(
        timeDeltasSurvivingRemoteWins([{ conflict: c, winner: 'remote' }], 'task'),
      ).toEqual([]);
    });

    it('never rebases a delta already covered by a readable winner', () => {
      const c = conflict(tick, [plan({ vectorClock: { A: 2, B: 1 } })]);
      expect(
        timeDeltasSurvivingRemoteWins([{ conflict: c, winner: 'remote' }], 'task'),
      ).toEqual([]);
    });

    // A covering remote op saw the delta: it was delivered and counts once.
    it('drops a delta the winner covers, so it is not sent again', () => {
      const covering = plan({ id: 'covering', vectorClock: { A: 2, B: 1 } });
      expect(survivors('remote', conflict(tick, [covering]))).toEqual([]);
    });

    it('keeps whole-entity LWW when either side writes or may write time', () => {
      const day = '2026-01-01';
      const timeEdit = edit(
        { timeSpentOnDay: { [day]: 5 } },
        { id: 'time', vectorClock: { B: 1 } },
      );
      const replaceRow = op({
        id: 'row',
        actionType: '[TASK] LWW Update' as ActionType,
        vectorClock: { B: 1 },
        payload: { actionPayload: { id: 'task-1' }, lwwUpdateMode: 'replace' },
      });
      expect(survivors('remote', conflict(tick, [timeEdit]))).toEqual([]);
      expect(survivors('remote', conflict(tick, [replaceRow]))).toEqual([]);
      expect(
        survivors('remote', conflict([timeEdit, delta({ id: 'd' })], [remotePlan])),
      ).toEqual([]);
    });
  });

  describe('supersededPatchFields', () => {
    it('lists the fields of readable single-entity edits', () => {
      expect(
        supersededPatchFields(
          [edit({ title: 'a' }), edit({ isDone: true, modified: 3 })],
          'TASK' as EntityType,
          'task',
          'task-1',
        ),
      ).toEqual(['title', 'isDone', 'modified', 'doneOn']);
    });

    it('keeps the whole entity for a reminder clear, as the conflict path does', () => {
      for (const field of ['dueWithTime', 'remindAt', 'reminderId', 'deadlineRemindAt']) {
        expect(
          supersededPatchFields(
            [edit({ title: 'a', [field]: undefined })],
            'TASK' as EntityType,
            'task',
            'task-1',
          ),
        )
          .withContext(field)
          .toBeUndefined();
      }
      expect(
        supersededPatchFields(
          [edit({ dueWithTime: 5 })],
          'TASK' as EntityType,
          'task',
          'task-1',
        ),
      ).toEqual(['dueWithTime']);
    });

    it('keeps the whole entity for deltas, opaque ops, LWW rows and types without a fallback', () => {
      const lwwRow = op({
        actionType: '[TASK] LWW Update' as ActionType,
        payload: {
          actionPayload: { id: 'task-1', title: 'a' },
          entityChanges: [],
          lwwUpdateMode: 'patch',
        },
      });
      for (const ops of [[delta()], [lwwRow], [op({ opType: OpType.Delete })]]) {
        expect(supersededPatchFields(ops, 'TASK' as EntityType, 'task', 'task-1'))
          .withContext(ops[0].actionType)
          .toBeUndefined();
      }
      expect(
        supersededPatchFields(
          [edit({ content: 'x' })],
          'NOTE' as EntityType,
          'note',
          'task-1',
        ),
      ).toBeUndefined();
    });
  });
  describe('done normalization', () => {
    it('clears doneOn beside an undone toggle, as the task reducer does', () => {
      const [{ changes }] = localWinningFieldGroups(
        sides([edit({ isDone: false })], [edit({ title: 'b' }, { timestamp: 500 })]),
      );
      expect('doneOn' in changes).toBeTrue();
      expect(changes['doneOn']).toBeUndefined();
    });

    it('keeps a doneOn the op carried', () => {
      expect(
        localWinningFieldGroups(
          sides(
            [edit({ isDone: true, doneOn: 7 })],
            [edit({ title: 'b' }, { timestamp: 500 })],
          ),
        )[0].changes['doneOn'],
      ).toBe(7);
    });

    // Won't do is a `wontDoOn` equal to `doneOn` (`isWontDoTask`), written by
    // one op, so the newer edit's `doneOn` decides: a `wontDoOn` left beside
    // another `doneOn` no longer counts.
    describe("won't do against a concurrent completion", () => {
      const wontDoAt = (t: number): Operation =>
        edit({ isDone: true, doneOn: t, wontDoOn: t }, { id: 'w', timestamp: t });
      const completionAt = (t: number): Operation =>
        edit({ isDone: true, doneOn: t }, { id: 'c', timestamp: t, clientId: 'B' });

      it('gives a newer completion its doneOn on both sides', () => {
        expect(localWinningFieldGroups(sides([wontDoAt(1000)], [completionAt(2000)])))
          .withContext("won't-do side")
          .toEqual([{ timestamp: 1000, changes: { wontDoOn: 1000 } }]);
        expect(localWinningFieldGroups(sides([completionAt(2000)], [wontDoAt(1000)])))
          .withContext('completion side')
          .toEqual([{ timestamp: 2000, changes: { isDone: true, doneOn: 2000 } }]);
      });

      it("gives a newer won't do its matching pair on both sides", () => {
        expect(localWinningFieldGroups(sides([wontDoAt(2000)], [completionAt(1000)])))
          .withContext("won't-do side")
          .toEqual([
            { timestamp: 2000, changes: { isDone: true, doneOn: 2000, wontDoOn: 2000 } },
          ]);
        expect(localWinningFieldGroups(sides([completionAt(1000)], [wontDoAt(2000)])))
          .withContext('completion side')
          .toEqual([]);
      });
    });
  });

  describe('survivingLocalFields / buildSurvivingFieldPatches', () => {
    const lwwRow = op({
      id: 'row',
      actionType: '[TASK] LWW Update' as ActionType,
      payload: {
        actionPayload: { id: 'task-1', title: 'row' },
        entityChanges: [],
        lwwUpdateMode: 'patch',
      },
    });
    const conflictOf = (
      localOps: Operation[],
      remoteOps: Operation[],
    ): EntityConflict => ({
      entityType: 'TASK' as EntityType,
      entityId: 'task-1',
      localOps,
      remoteOps,
    });

    it('re-emits only the local fields the winning row left in state', () => {
      const local = edit({ title: 'mine', isDone: true }, { id: 'l' });
      expect(
        survivingLocalFields(
          conflictOf([local], [lwwRow]),
          { id: 'task-1', title: 'row', isDone: true, doneOn: 5 },
          'task',
        ),
      ).toEqual({ isDone: true, doneOn: 5 });
    });

    it('re-emits nothing when the row overwrote every local field', () => {
      const local = edit({ title: 'mine' }, { id: 'l' });
      expect(
        survivingLocalFields(conflictOf([local], [lwwRow]), { title: 'row' }, 'task'),
      ).toBeUndefined();
    });

    it('re-emits what survived a readable or opaque winner of this entity (#11184)', () => {
      const local = edit({ isDone: true }, { id: 'l' });
      const state = { isDone: true, doneOn: 5 };
      const plan = op({
        actionType: '[Task Shared] planTasksForToday' as ActionType,
        entityIds: ['task-1'],
        payload: { taskIds: ['task-1'], today: '2026-11-20' },
      });
      expect(survivingLocalFields(conflictOf([local], [plan]), state, 'task'))
        .withContext('opaque plan for today')
        .toEqual({ isDone: true, doneOn: 5 });
      expect(
        survivingLocalFields(conflictOf([local], [edit({ title: 'x' })]), state, 'task'),
      )
        .withContext('readable edit')
        .toEqual({ isDone: true, doneOn: 5 });
    });

    describe('a local auto-plan beside the losing edits (#12280)', () => {
      const plan = op({
        id: 'plan',
        actionType: '[Task Shared] planTasksForToday' as ActionType,
        entityIds: ['task-1'],
        payload: { taskIds: ['task-1'], today: '2026-11-20' },
      });
      const notes = edit({ notes: 'mine' }, { id: 'l' });
      const state = { id: 'task-1', notes: 'theirs', dueDay: '2026-11-20' };

      it('re-sends the due day from state when no remote op writes it', () => {
        expect(
          survivingLocalFields(
            conflictOf([plan, notes], [edit({ notes: 'theirs' }, { id: 'r' })]),
            state,
            'task',
          ),
        ).toEqual({ dueDay: '2026-11-20' });
      });

      it('re-sends nothing when a remote op writes the due day', () => {
        expect(
          survivingLocalFields(
            conflictOf([plan, notes], [edit({ dueDay: '2026-11-21' }, { id: 'r' })]),
            { ...state, dueDay: '2026-11-21' },
            'task',
          ),
        ).toBeUndefined();
      });

      const planOf = (taskIds: string[]): Operation =>
        op({
          id: 'r',
          actionType: '[Task Shared] planTasksForToday' as ActionType,
          entityIds: taskIds,
          payload: { taskIds, today: '2026-11-20' },
        });
      const collidingWinners: [string, Operation][] = [
        ['plans the task', planOf(['task-1'])],
        ['plans several tasks', planOf(['task-1', 'task-2'])],
        ['sets another due day', edit({ dueDay: '2026-11-21' }, { id: 'r' })],
      ];
      for (const [winner, remoteOp] of collidingWinners) {
        it(`re-sends only the surviving edit when the remote side ${winner} (#12609)`, () => {
          expect(
            survivingLocalFields(
              conflictOf([edit({ title: 'mine' }, { id: 'l' }), plan], [remoteOp]),
              { id: 'task-1', title: 'mine', dueDay: '2026-11-21' },
              'task',
            ),
          ).toEqual({ title: 'mine' });
        });
      }

      it('re-sends only the surviving edit beside a local plan of several tasks (#12609)', () => {
        const bulkPlan = { ...planOf(['task-1', 'task-2']), id: 'p' };
        expect(
          survivingLocalFields(
            conflictOf([edit({ title: 'mine' }, { id: 'l' }), bulkPlan], [notes]),
            { id: 'task-1', title: 'mine', notes: 'n', dueDay: '2026-11-20' },
            'task',
          ),
        ).toEqual({ title: 'mine' });
      });
    });

    it('leaves a delete winner to the whole-entity path', () => {
      const local = edit({ isDone: true }, { id: 'l' });
      const remove = op({ opType: OpType.Delete });
      expect(
        survivingLocalFields(conflictOf([local], [remove]), { isDone: true }, 'task'),
      ).toBeUndefined();
    });

    it('re-emits what survived a winner that also plans other tasks (#11184)', () => {
      const local = edit({ isDone: true, doneOn: 5 }, { id: 'l' });
      const bulkPlan = op({
        actionType: '[Task Shared] planTasksForToday' as ActionType,
        entityIds: ['task-1', 'task-2'],
        payload: { taskIds: ['task-1', 'task-2'] },
      });
      expect(
        survivingLocalFields(
          conflictOf([local], [bulkPlan]),
          { isDone: true, doneOn: 5, dueDay: '2026-11-20' },
          'task',
        ),
      ).toEqual({ isDone: true, doneOn: 5 });
    });

    describe("this device's own pending patch rows (#11184)", () => {
      const ownRow = (
        actionPayload: Record<string, unknown>,
        over: Partial<Operation> = {},
      ): Operation =>
        op({
          id: 'own-row',
          actionType: '[TASK] LWW Update' as ActionType,
          payload: { actionPayload, entityChanges: [], lwwUpdateMode: 'patch' },
          ...over,
        });

      it('reads a patch row by its keys, beside the edit it re-sent', () => {
        const original = edit({ isDone: true, doneOn: 5 }, { id: 'l' });
        const row = ownRow({ id: 'task-1', isDone: true, doneOn: 5 });
        expect(
          survivingLocalFields(
            conflictOf([original, row], [lwwRow]),
            { id: 'task-1', title: 'row', isDone: true, doneOn: 5 },
            'task',
          ),
        ).toEqual({ isDone: true, doneOn: 5 });
      });

      it('re-sends only declared clears, not undefined keys of a row', () => {
        // the re-send lists its undefined keys as clears: an accidental
        // `parentId: undefined` would detach the task on every device
        const row = ownRow(
          { id: 'task-1', isDone: true, parentId: undefined, notes: undefined },
          {
            payload: {
              actionPayload: { id: 'task-1', isDone: true, parentId: undefined },
              entityChanges: [],
              lwwUpdateMode: 'patch',
              clearedFields: ['notes'],
            },
          },
        );
        const fields = survivingLocalFields(
          conflictOf([row], [lwwRow]),
          { id: 'task-1', title: 'row', isDone: true, doneOn: 5 },
          'task',
        );
        expect(Object.keys(fields ?? {}).sort()).toEqual(['doneOn', 'isDone', 'notes']);
      });

      it('re-emits nothing for a field the winner overwrote', () => {
        const row = ownRow({ id: 'task-1', title: 'mine' });
        expect(
          survivingLocalFields(conflictOf([row], [lwwRow]), { title: 'row' }, 'task'),
        ).toBeUndefined();
      });

      it('keeps a replace row or a reminder clear on the whole-entity path', () => {
        const state = { id: 'task-1', isDone: true };
        const replace = op({
          id: 'own-replace',
          actionType: '[TASK] LWW Update' as ActionType,
          payload: {
            actionPayload: { id: 'task-1', isDone: true },
            entityChanges: [],
            lwwUpdateMode: 'replace',
          },
        });
        const reminderClear = op({
          id: 'own-clear',
          actionType: '[TASK] LWW Update' as ActionType,
          payload: {
            actionPayload: { id: 'task-1', isDone: true },
            entityChanges: [],
            lwwUpdateMode: 'patch',
            clearedFields: ['remindAt'],
          },
        });
        for (const row of [replace, reminderClear]) {
          expect(survivingLocalFields(conflictOf([row], [lwwRow]), state, 'task'))
            .withContext(row.id)
            .toBeUndefined();
        }
      });
    });

    it('builds one patch per entity, only for remote wins whose local ops are pending', async () => {
      const local = edit({ isDone: true }, { id: 'l' });
      const conflict = conflictOf([local], [lwwRow]);
      const createPatch = jasmine
        .createSpy('createPatch')
        .and.callFake((_c: EntityConflict, fields: Record<string, unknown>) =>
          op({ id: 'patch', payload: fields }),
        );
      const deps = {
        getState: async (): Promise<unknown> => ({ isDone: true }),
        payloadKeyFor: (): string => 'task',
        createPatch,
      };
      const patches = await buildSurvivingFieldPatches(
        [
          { conflict, winner: 'remote' },
          { conflict, winner: 'remote' },
        ],
        new Set(['l']),
        deps,
      );
      expect(patches.length).toBe(1);
      expect(createPatch).toHaveBeenCalledWith(conflict, {
        isDone: true,
        doneOn: undefined,
      });
      expect(
        await buildSurvivingFieldPatches(
          [{ conflict, winner: 'local' }],
          new Set(['l']),
          deps,
        ),
      ).toEqual([]);
      expect(
        await buildSurvivingFieldPatches(
          [{ conflict, winner: 'remote' }],
          new Set(),
          deps,
        ),
      ).toEqual([]);
    });

    it('re-sends a done beside a time delta kept pending, without its time (#11184)', async () => {
      const kept = delta({ id: 'kept' });
      const done = edit({ isDone: true }, { id: 'l' });
      const conflict = conflictOf([kept, done], [lwwRow]);
      const createPatch = jasmine
        .createSpy('createPatch')
        .and.callFake((_c: EntityConflict, fields: Record<string, unknown>) =>
          op({ id: 'patch', payload: fields }),
        );
      const deps = {
        getState: async (): Promise<unknown> => ({
          isDone: true,
          doneOn: 5,
          timeSpent: 1000,
          // eslint-disable-next-line @typescript-eslint/naming-convention
          timeSpentOnDay: { '2026-01-01': 1000 },
        }),
        payloadKeyFor: (): string => 'task',
        createPatch,
      };
      // The caller passes the rejected done and the kept delta as pending.
      const patches = await buildSurvivingFieldPatches(
        [{ conflict, winner: 'remote' }],
        new Set(['l', 'kept']),
        deps,
      );
      expect(patches.length).toBe(1);
      expect(createPatch).toHaveBeenCalledWith(conflict, { isDone: true, doneOn: 5 });
    });
  });
});

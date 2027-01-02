import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { BehaviorSubject, of } from 'rxjs';
import { TaskRepeatCleanupEffects } from './task-repeat-cleanup.effects';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { SyncWrapperService } from '../../../imex/sync/sync-wrapper.service';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { DeletedTaskIssueSidecarService } from '../../issue/two-way-sync/deleted-task-issue-sidecar.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import {
  DEFAULT_TASK,
  Task,
  TaskReminderOptionId,
  TaskWithSubTasks,
} from '../../tasks/task.model';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { selectAllTaskRepeatCfgs } from './task-repeat-cfg.selectors';
import { DEFAULT_TASK_REPEAT_CFG, TaskRepeatCfg } from '../task-repeat-cfg.model';
import { DateService } from '../../../core/date/date.service';
import { getDateTimeFromClockString } from '../../../util/get-date-time-from-clock-string';
import { remindOptionToMilliseconds } from '../../tasks/util/remind-option-to-milliseconds';
import { TODAY_TAG } from '../../tag/tag.const';
import { TaskTimeSyncService } from '../../tasks/task-time-sync.service';
import { selectConfigFeatureState } from '../../config/store/global-config.reducer';
import { GlobalConfigState } from '../../config/global-config.model';
import { getRepeatableTaskId } from '../get-repeatable-task-id.util';
import { findFallBackSunday, findSpringForwardSunday } from '../../tasks/dst.test-helper';

describe('TaskRepeatCleanupEffects', () => {
  let effects: TaskRepeatCleanupEffects;
  let store: jasmine.SpyObj<Store>;
  let repeatableTasks$: BehaviorSubject<TaskWithSubTasks[]>;
  let repeatCfgs$: BehaviorSubject<TaskRepeatCfg[]>;
  let globalCfg$: BehaviorSubject<Partial<GlobalConfigState>>;
  let taskTimeSync: jasmine.SpyObj<TaskTimeSyncService>;
  let startOfNextDayDiffMs: number;

  const DAY_MS = 24 * 60 * 60 * 1000;
  const todayMs = new Date().setHours(12, 0, 0, 0);
  const yesterdayMs = todayMs - DAY_MS;
  const tomorrowMs = todayMs + DAY_MS;

  const wrapWithSubTasks = (task: Task): TaskWithSubTasks => ({
    ...task,
    subTasks: [],
  });

  const getDispatchedDeleteIds = (): string[] => {
    const deleteCalls = store.dispatch.calls.allArgs().filter(([action]) => {
      const a = action as unknown as { type: string };
      return a.type === TaskSharedActions.deleteTasks.type;
    });
    return deleteCalls.flatMap(
      ([action]) =>
        (action as unknown as ReturnType<typeof TaskSharedActions.deleteTasks>).taskIds,
    );
  };

  beforeEach(() => {
    repeatableTasks$ = new BehaviorSubject<TaskWithSubTasks[]>([]);
    repeatCfgs$ = new BehaviorSubject<TaskRepeatCfg[]>([]);
    globalCfg$ = new BehaviorSubject<Partial<GlobalConfigState>>({
      timeTracking: {
        defaultEstimate: 0,
        defaultEstimateSubTasks: 0,
      } as GlobalConfigState['timeTracking'],
    });
    startOfNextDayDiffMs = 0;

    const storeSpy = jasmine.createSpyObj<Store>('Store', ['select', 'dispatch']);
    storeSpy.select.and.callFake((selector: unknown) =>
      selector === selectAllTaskRepeatCfgs
        ? (repeatCfgs$.asObservable() as ReturnType<Store['select']>)
        : selector === selectConfigFeatureState
          ? (globalCfg$.asObservable() as ReturnType<Store['select']>)
          : (repeatableTasks$.asObservable() as ReturnType<Store['select']>),
    );

    const syncTriggerSpy = {
      afterInitialSyncDoneStrict$: of(true),
    };

    const globalTrackingSpy = {
      todayDateStr$: new BehaviorSubject(getDbDateStr(todayMs)),
    };

    const syncWrapperSpy = {
      afterCurrentSyncDoneOrSyncDisabled$: of(true),
    };

    const hydrationStateSpy = jasmine.createSpyObj<HydrationStateService>(
      'HydrationStateService',
      ['isInSyncWindow'],
      { isInSyncWindow$: of(false) },
    );
    hydrationStateSpy.isInSyncWindow.and.returnValue(false);

    const sidecarSpy = jasmine.createSpyObj<DeletedTaskIssueSidecarService>(
      'DeletedTaskIssueSidecarService',
      ['set'],
    );
    taskTimeSync = jasmine.createSpyObj('TaskTimeSyncService', ['clearOne']);

    TestBed.configureTestingModule({
      providers: [
        TaskRepeatCleanupEffects,
        { provide: Store, useValue: storeSpy },
        { provide: SyncTriggerService, useValue: syncTriggerSpy },
        { provide: GlobalTrackingIntervalService, useValue: globalTrackingSpy },
        { provide: SyncWrapperService, useValue: syncWrapperSpy },
        { provide: HydrationStateService, useValue: hydrationStateSpy },
        { provide: DeletedTaskIssueSidecarService, useValue: sidecarSpy },
        { provide: TaskTimeSyncService, useValue: taskTimeSync },
        {
          provide: DateService,
          useValue: {
            todayStr: () => getDbDateStr(todayMs),
            getStartOfNextDayDiffMs: () => startOfNextDayDiffMs,
          },
        },
      ],
    });

    effects = TestBed.inject(TaskRepeatCleanupEffects);
    store = TestBed.inject(Store) as jasmine.SpyObj<Store>;
  });

  describe('cleanupDuplicateRepeatInstances$', () => {
    it("regression #7718: should NOT delete yesterday's UNTRACKED recurring instance when today's instance exists", fakeAsync(() => {
      const yesterdayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'yesterday-untracked',
        title: 'Untracked recurring task',
        repeatCfgId: 'cfg-1',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'today-fresh',
        title: 'Untracked recurring task',
        repeatCfgId: 'cfg-1',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayInstance),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext(
          'Bug #7718: legitimate previous-day overdue instance must remain so it shows in Overdue panel',
        )
        .toEqual([]);

      sub.unsubscribe();
    }));

    it("control: should NOT delete yesterday's TRACKED recurring instance when today's instance exists", fakeAsync(() => {
      const yesterdayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'yesterday-tracked',
        title: 'Tracked recurring task',
        repeatCfgId: 'cfg-2',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 15 * 60 * 1000,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'today-tracked',
        title: 'Tracked recurring task',
        repeatCfgId: 'cfg-2',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayInstance),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('Tracked overdue instances must never be cleaned up')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('still deletes genuine same-day duplicates (the original purpose of the cleanup)', fakeAsync(() => {
      // Simulates the sync-bug scenario this effect was built for: two instances
      // both created TODAY for the same repeatCfgId. Older one is stale.
      const olderToday: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'today-stale',
        title: 'Duplicate',
        repeatCfgId: 'cfg-3',
        created: todayMs - 60_000,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };
      const newerToday: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'today-newest',
        title: 'Duplicate',
        repeatCfgId: 'cfg-3',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([wrapWithSubTasks(olderToday), wrapWithSubTasks(newerToday)]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      // The older instance is removed; the newer one survives.
      expect(getDispatchedDeleteIds()).toEqual(['today-stale']);
      expect(taskTimeSync.clearOne).toHaveBeenCalledOnceWith('today-stale');

      sub.unsubscribe();
    }));

    it('includes subtasks when deleting a duplicate parent instance', fakeAsync(() => {
      const staleSubtask: Task = {
        ...DEFAULT_TASK,
        id: 'stale-subtask',
        parentId: 'today-stale-parent',
        projectId: 'p1',
        title: 'Subtask',
        created: todayMs - 60_000,
        dueDay: getDbDateStr(todayMs),
      };
      const staleParent: TaskWithSubTasks = {
        ...DEFAULT_TASK,
        id: 'today-stale-parent',
        projectId: 'p1',
        title: 'Duplicate',
        repeatCfgId: 'cfg-with-subtask',
        created: todayMs - 60_000,
        dueDay: getDbDateStr(todayMs),
        subTaskIds: [staleSubtask.id],
        subTasks: [staleSubtask],
      };
      const newestParent = wrapWithSubTasks({
        ...DEFAULT_TASK,
        id: 'today-newest-parent',
        projectId: 'p1',
        title: 'Duplicate',
        repeatCfgId: 'cfg-with-subtask',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
      });
      repeatableTasks$.next([staleParent, newestParent]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      const deleteAction = store.dispatch.calls
        .allArgs()
        .map(
          ([action]) =>
            action as unknown as ReturnType<typeof TaskSharedActions.deleteTasks>,
        )
        .find((action) => action.type === TaskSharedActions.deleteTasks.type);
      expect(deleteAction?.taskIds).toEqual(['today-stale-parent']);
      expect(deleteAction?.tasks?.map(({ id }) => id)).toEqual([
        'today-stale-parent',
        'stale-subtask',
      ]);
      expect(taskTimeSync.clearOne.calls.allArgs()).toEqual([
        ['today-stale-parent'],
        ['stale-subtask'],
      ]);

      sub.unsubscribe();
    }));

    it("keeps another timezone's previous-day instance whose creation time reads as today", fakeAsync(() => {
      // Created at noon of yesterday on a device behind this timezone: the
      // timestamp reads as today here, the id names yesterday.
      const eightHoursMs = 8 * 60 * 60 * 1000;
      const yesterdayElsewhere: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: getRepeatableTaskId('cfg-tz', getDbDateStr(yesterdayMs)),
        repeatCfgId: 'cfg-tz',
        created: todayMs - eightHoursMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: getRepeatableTaskId('cfg-tz', getDbDateStr(todayMs)),
        repeatCfgId: 'cfg-tz',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayElsewhere),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds()).toEqual([]);

      sub.unsubscribe();
    }));

    it('keeps a legacy-id instance whose creation time reads as the day of a deterministic one', fakeAsync(() => {
      // The task made repeatable on a device behind this timezone keeps its
      // random id; its creation time reads as yesterday here, its day was the
      // day before.
      const fourHoursMs = 4 * 60 * 60 * 1000;
      const convertedElsewhere: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'converted-elsewhere',
        repeatCfgId: 'cfg-tz2',
        created: yesterdayMs - fourHoursMs,
        dueDay: getDbDateStr(yesterdayMs - DAY_MS),
        isDone: false,
        timeSpent: 0,
      };
      const yesterdayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: getRepeatableTaskId('cfg-tz2', getDbDateStr(yesterdayMs)),
        repeatCfgId: 'cfg-tz2',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(convertedElsewhere),
        wrapWithSubTasks(yesterdayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds()).toEqual([]);

      sub.unsubscribe();
    }));

    it('does nothing when only a single instance exists per repeatCfgId', fakeAsync(() => {
      const onlyInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'sole',
        repeatCfgId: 'cfg-4',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([wrapWithSubTasks(onlyInstance)]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds()).toEqual([]);

      sub.unsubscribe();
    }));
  });

  describe('skipOverdue cross-day cleanup (#7977)', () => {
    const skipOverdueCfg = (
      id: string,
      notes = '',
      overrides: Partial<TaskRepeatCfg> = {},
    ): TaskRepeatCfg =>
      ({
        ...DEFAULT_TASK_REPEAT_CFG,
        id,
        skipOverdue: true,
        notes,
        ...overrides,
      }) as TaskRepeatCfg;

    it("deletes yesterday's EMPTY overdue instance once today's instance exists", fakeAsync(() => {
      repeatCfgs$.next([skipOverdueCfg('cfg-so', '', { title: 'Water plants' })]);
      const yesterdayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'so-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-so',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'so-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-so',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayInstance),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('the empty stale overdue instance is removed, today survives')
        .toEqual(['so-yesterday']);

      sub.unsubscribe();
    }));

    // It replaces the overdue one only from its own day on.
    it('keeps an EMPTY overdue instance next to one finished before its day (#8452)', fakeAsync(() => {
      repeatCfgs$.next([skipOverdueCfg('cfg-early', '', { title: 'Water plants' })]);
      const instance = (day: string, isDone: boolean): Task => ({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: getRepeatableTaskId('cfg-early', day),
        title: 'Water plants',
        repeatCfgId: 'cfg-early',
        created: new Date(`${day}T12:00:00`).getTime(),
        dueDay: day,
        isDone,
      });
      repeatableTasks$.next([
        wrapWithSubTasks(instance(getDbDateStr(yesterdayMs), false)),
        wrapWithSubTasks(instance('2099-06-20', true)),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds()).toEqual([]);
      sub.unsubscribe();
    }));

    it('deletes an EMPTY overdue instance that has a deterministic id', fakeAsync(() => {
      repeatCfgs$.next([skipOverdueCfg('cfg-so-rpt', '', { title: 'Water plants' })]);
      const instance = (dayMs: number): Task => ({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: getRepeatableTaskId('cfg-so-rpt', getDbDateStr(dayMs)),
        title: 'Water plants',
        repeatCfgId: 'cfg-so-rpt',
        created: dayMs,
        dueDay: getDbDateStr(dayMs),
        isDone: false,
        timeSpent: 0,
      });

      repeatableTasks$.next([
        wrapWithSubTasks(instance(yesterdayMs)),
        wrapWithSubTasks(instance(todayMs)),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('"Only keep the latest" groups by config, whatever the ids name')
        .toEqual([getRepeatableTaskId('cfg-so-rpt', getDbDateStr(yesterdayMs))]);

      sub.unsubscribe();
    }));

    it("deletes yesterday's EMPTY timed overdue instance when schedule matches the template", fakeAsync(() => {
      const dueWithTime = getDateTimeFromClockString('09:00', yesterdayMs);
      repeatCfgs$.next([
        skipOverdueCfg('cfg-timed-template', '', {
          title: 'Water plants',
          startTime: '09:00',
          remindAt: TaskReminderOptionId.m15,
        }),
      ]);
      const yesterdayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'timed-template-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-timed-template',
        created: yesterdayMs,
        dueDay: undefined,
        dueWithTime,
        remindAt: remindOptionToMilliseconds(dueWithTime, TaskReminderOptionId.m15),
        isDone: false,
        timeSpent: 0,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'timed-template-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-timed-template',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayInstance),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds()).toEqual(['timed-template-yesterday']);

      sub.unsubscribe();
    }));

    it('deletes late-night overdue instances placed after the day boundary (#3378)', fakeAsync(() => {
      startOfNextDayDiffMs = 5 * 60 * 60 * 1000;
      repeatCfgs$.next([
        skipOverdueCfg('cfg-late-night', '', {
          title: 'Make the bed',
          startTime: '02:00',
          remindAt: TaskReminderOptionId.AtStart,
        }),
      ]);
      const lateNightInstance = (id: string, logicalDayMs: number): Task => {
        const dueWithTime = getDateTimeFromClockString('02:00', logicalDayMs + DAY_MS);
        return {
          ...DEFAULT_TASK,
          projectId: 'p1',
          id,
          title: 'Make the bed',
          repeatCfgId: 'cfg-late-night',
          created: logicalDayMs,
          dueDay: undefined,
          dueWithTime,
          remindAt: dueWithTime,
          isDone: false,
          timeSpent: 0,
        };
      };
      // created for logical yesterday -> due today 02:00, still logical yesterday
      const yesterdayInstance = lateNightInstance('late-night-yesterday', yesterdayMs);
      // written by a client without #3378: due on the calendar day itself
      const legacyInstance: Task = {
        ...lateNightInstance('late-night-legacy', yesterdayMs - DAY_MS),
        dueWithTime: getDateTimeFromClockString('02:00', yesterdayMs),
        remindAt: getDateTimeFromClockString('02:00', yesterdayMs),
      };
      const todayInstance = lateNightInstance('late-night-today', todayMs);

      repeatableTasks$.next([
        wrapWithSubTasks(legacyInstance),
        wrapWithSubTasks(yesterdayInstance),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds().sort()).toEqual([
        'late-night-legacy',
        'late-night-yesterday',
      ]);

      sub.unsubscribe();
    }));

    // An untouched instance due on the spring-forward day plus a newer one
    // (#12038). Hours are relative to the skipped hour.
    const expectSpringForwardCleanup = (
      { startHour, dayStartHour }: { startHour: number; dayStartHour: number },
      today: 'sunday' | 'monday',
      expectedIds: string[],
    ): void => {
      const gap = findSpringForwardSunday(2026);
      if (!gap) {
        pending('This timezone has no spring-forward transition');
        return;
      }
      const { sunday, missingHour } = gap;
      const startTime = `0${missingHour + startHour}:30`;
      const todayDate = new Date(sunday);
      todayDate.setDate(todayDate.getDate() + (today === 'monday' ? 1 : 0));
      spyOn(TestBed.inject(DateService), 'todayStr').and.returnValue(
        getDbDateStr(todayDate),
      );
      startOfNextDayDiffMs = (missingHour + dayStartHour) * 60 * 60 * 1000;
      repeatCfgs$.next([skipOverdueCfg('cfg-dst', '', { title: 'Bed', startTime })]);
      const base: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'dst-instance',
        title: 'Bed',
        repeatCfgId: 'cfg-dst',
        created: sunday.getTime(),
        dueWithTime: getDateTimeFromClockString(startTime, sunday),
      };
      const newer: Task = { ...base, id: 'dst-newer', created: base.created + DAY_MS };
      repeatableTasks$.next([wrapWithSubTasks(base), wrapWithSubTasks(newer)]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);
      sub.unsubscribe();
      expect(getDispatchedDeleteIds()).toEqual(expectedIds);
    };

    it('deletes an overdue instance due just after the day start on a spring-forward day', fakeAsync(() => {
      expectSpringForwardCleanup({ startHour: 2, dayStartHour: 2 }, 'monday', [
        'dst-instance',
      ]);
    }));

    it("keeps today's instance due just after the day start on a spring-forward day", fakeAsync(() => {
      expectSpringForwardCleanup({ startHour: 2, dayStartHour: 2 }, 'sunday', []);
    }));

    it('deletes an overdue instance whose start time falls in the skipped hour', fakeAsync(() => {
      // In Berlin, Saturday's 02:30 moves to 03:30, past the 03:00 day start.
      // It is still Saturday's instance, so it is overdue on Sunday.
      expectSpringForwardCleanup({ startHour: 0, dayStartHour: 1 }, 'sunday', [
        'dst-instance',
      ]);
    }));

    // Saturday's late-night instance plus Sunday's newer one. In Berlin the day
    // starts at 04:00 and the instance is due on Sunday at 03:30, but Sunday
    // counts as today from 03:00 on, 4h after midnight.
    const expectFallBackCleanup = (
      hoursAfterDayChange: number,
      expectedIds: string[],
    ): void => {
      const fallBack = findFallBackSunday(2026);
      if (!fallBack) {
        pending('This timezone has no fall-back transition');
        return;
      }
      const { sunday, repeatedHour } = fallBack;
      const hourMs = 60 * 60 * 1000;
      const startTime = `0${repeatedHour + 1}:30`;
      startOfNextDayDiffMs = (repeatedHour + 2) * hourMs;
      const dayChange = sunday.getTime() + startOfNextDayDiffMs;
      const msAfterDayChange = hoursAfterDayChange * hourMs;
      jasmine.clock().mockDate(new Date(dayChange + msAfterDayChange));
      spyOn(TestBed.inject(DateService), 'todayStr').and.callFake(() =>
        getDbDateStr(Date.now() - startOfNextDayDiffMs),
      );
      repeatCfgs$.next([skipOverdueCfg('cfg-dst', '', { title: 'Bed', startTime })]);
      const saturday = new Date(sunday);
      saturday.setDate(saturday.getDate() - 1);
      const base: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'dst-instance',
        title: 'Bed',
        repeatCfgId: 'cfg-dst',
        created: saturday.getTime(),
        dueWithTime: getDateTimeFromClockString(startTime, sunday),
      };
      const newer: Task = { ...base, id: 'dst-newer', created: Date.now() };
      repeatableTasks$.next([wrapWithSubTasks(base), wrapWithSubTasks(newer)]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);
      sub.unsubscribe();
      expect(getDispatchedDeleteIds()).toEqual(expectedIds);
    };

    it('keeps an instance that is not due yet when a fall-back night changes the day early', fakeAsync(() => {
      expectFallBackCleanup(0, []);
    }));

    it('deletes the instance of a fall-back night once it is overdue', fakeAsync(() => {
      expectFallBackCleanup(1, ['dst-instance']);
    }));

    it('deletes timed overdue instances whose reminder was cleared or snoozed', fakeAsync(() => {
      // remindAt is app-managed: firing + dismissing clears it, snoozing rewrites
      // it to a new time. Neither is a user edit, so both must still be reaped.
      const weekMs = 7 * DAY_MS;
      const lastWeekMs = todayMs - weekMs;
      const twoDaysAgoMs = yesterdayMs - DAY_MS;
      const oneHourMs = 60 * 60 * 1000;
      const yesterdayDue = getDateTimeFromClockString('20:00', yesterdayMs);
      const lastWeekDue = getDateTimeFromClockString('20:00', lastWeekMs);
      const twoDaysAgoDue = getDateTimeFromClockString('20:00', twoDaysAgoMs);
      repeatCfgs$.next([
        skipOverdueCfg('cfg-reminder', '', {
          title: 'Export Bookmarks',
          startTime: '20:00',
          remindAt: TaskReminderOptionId.AtStart,
        }),
      ]);
      const base = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        title: 'Export Bookmarks',
        repeatCfgId: 'cfg-reminder',
        dueDay: undefined,
        isDone: false,
        timeSpent: 0,
      };
      const dismissed: Task = {
        ...base,
        id: 'reminder-dismissed',
        created: yesterdayMs,
        dueWithTime: yesterdayDue,
        // fired, then dismissed -> dismissReminderOnly cleared remindAt
        remindAt: undefined,
      };
      const snoozed: Task = {
        ...base,
        id: 'reminder-snoozed',
        created: lastWeekMs,
        dueWithTime: lastWeekDue,
        // snoozed 1h from the notification -> rewritten, dueWithTime untouched
        remindAt: lastWeekDue + oneHourMs,
      };
      const snoozedActive: Task = {
        ...base,
        id: 'reminder-snoozed-active',
        created: twoDaysAgoMs,
        dueWithTime: twoDaysAgoDue,
        // snoozed into the FUTURE and not fired again yet. Still reaped: making
        // the verdict depend on Date.now() would make it depend on when the
        // reaper runs.
        remindAt: todayMs + oneHourMs,
      };
      const todayInstance: Task = {
        ...base,
        id: 'reminder-today',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
      };

      repeatableTasks$.next([
        wrapWithSubTasks(dismissed),
        wrapWithSubTasks(snoozed),
        wrapWithSubTasks(snoozedActive),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds().sort()).toEqual([
        'reminder-dismissed',
        'reminder-snoozed',
        'reminder-snoozed-active',
      ]);

      sub.unsubscribe();
    }));

    it('keeps a day-planned overdue instance that carries a reminder', fakeAsync(() => {
      // No in-app path sets remindAt without a dueWithTime, so a day-planned
      // instance that has one was marked deliberately via PluginAPI.updateTask.
      // Covers both branches that still compare it: the timed config's
      // "scheduled action not run yet" shape, and the untimed config.
      repeatCfgs$.next([
        skipOverdueCfg('cfg-timed-plugin', '', {
          title: 'Timed Plugin Reminder',
          startTime: '20:00',
          remindAt: TaskReminderOptionId.AtStart,
        }),
        skipOverdueCfg('cfg-untimed-plugin', '', { title: 'Untimed Plugin Reminder' }),
      ]);
      const base = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        isDone: false,
        timeSpent: 0,
      };
      const mkPair = (cfgId: string, title: string): Task[] => [
        {
          ...base,
          id: `${cfgId}-yesterday`,
          title,
          repeatCfgId: cfgId,
          created: yesterdayMs,
          dueDay: getDbDateStr(yesterdayMs),
          remindAt: getDateTimeFromClockString('20:00', yesterdayMs),
        },
        {
          ...base,
          id: `${cfgId}-today`,
          title,
          repeatCfgId: cfgId,
          created: todayMs,
          dueDay: getDbDateStr(todayMs),
        },
      ];

      repeatableTasks$.next(
        [
          ...mkPair('cfg-timed-plugin', 'Timed Plugin Reminder'),
          ...mkPair('cfg-untimed-plugin', 'Untimed Plugin Reminder'),
        ].map(wrapWithSubTasks),
      );

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds()).toEqual([]);

      sub.unsubscribe();
    }));

    it('keeps an overdue instance whose schedule differs from the template', fakeAsync(() => {
      const editedDueWithTime = getDateTimeFromClockString('10:00', yesterdayMs);
      repeatCfgs$.next([
        skipOverdueCfg('cfg-schedule', '', {
          title: 'Water plants',
          startTime: '09:00',
          remindAt: TaskReminderOptionId.m15,
        }),
      ]);
      const yesterdayEdited: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'schedule-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-schedule',
        created: yesterdayMs,
        dueDay: undefined,
        dueWithTime: editedDueWithTime,
        remindAt: remindOptionToMilliseconds(editedDueWithTime, TaskReminderOptionId.m15),
        isDone: false,
        timeSpent: 0,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'schedule-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-schedule',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayEdited),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('an instance with a user-edited schedule must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('keeps an overdue instance with deadline metadata', fakeAsync(() => {
      repeatCfgs$.next([skipOverdueCfg('cfg-deadline', '', { title: 'Water plants' })]);
      const yesterdayEdited: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'deadline-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-deadline',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        deadlineDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'deadline-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-deadline',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayEdited),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('an instance with user-added deadline metadata must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    [
      {
        name: 'deletes an overdue instance whose deadline came from the template',
        yesterdayDeadlineMs: todayMs,
        expectedDeleteIds: ['dl-yesterday'],
      },
      {
        name: 'keeps an overdue instance whose template deadline the user moved',
        yesterdayDeadlineMs: tomorrowMs,
        expectedDeleteIds: [],
      },
    ].forEach(({ name, yesterdayDeadlineMs, expectedDeleteIds }) => {
      it(`${name} (#10983)`, fakeAsync(() => {
        repeatCfgs$.next([
          skipOverdueCfg('cfg-dl', '', { title: 'Water plants', deadlineOffsetDays: 1 }),
        ]);
        const yesterdayInstance: Task = {
          ...DEFAULT_TASK,
          projectId: 'p1',
          id: 'dl-yesterday',
          title: 'Water plants',
          repeatCfgId: 'cfg-dl',
          created: yesterdayMs,
          dueDay: getDbDateStr(yesterdayMs),
          deadlineDay: getDbDateStr(yesterdayDeadlineMs),
          isDone: false,
          timeSpent: 0,
        };
        const todayInstance: Task = {
          ...DEFAULT_TASK,
          projectId: 'p1',
          id: 'dl-today',
          title: 'Water plants',
          repeatCfgId: 'cfg-dl',
          created: todayMs,
          dueDay: getDbDateStr(todayMs),
          deadlineDay: getDbDateStr(tomorrowMs),
          isDone: false,
          timeSpent: 0,
        };

        repeatableTasks$.next([
          wrapWithSubTasks(yesterdayInstance),
          wrapWithSubTasks(todayInstance),
        ]);

        const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
        tick(3001);

        expect(getDispatchedDeleteIds())
          .withContext('only an untouched template deadline may be reaped')
          .toEqual(expectedDeleteIds);

        sub.unsubscribe();
      }));
    });

    it('ignores TODAY_TAG when checking whether tags match the template', fakeAsync(() => {
      repeatCfgs$.next([
        skipOverdueCfg('cfg-today-tag', '', {
          title: 'Water plants',
          tagIds: [TODAY_TAG.id, 'tag-a'],
        }),
      ]);
      const yesterdayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'today-tag-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-today-tag',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
        tagIds: ['tag-a'],
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'today-tag-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-today-tag',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
        tagIds: ['tag-a'],
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayInstance),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds()).toEqual(['today-tag-yesterday']);

      sub.unsubscribe();
    }));

    for (const [cfgPriority, taskPriority, shouldDelete] of [
      [3, 3, true],
      ['high', 3, true],
      [3, null, false],
      [undefined, 3, false],
    ] as const) {
      it(`compares template priority ${cfgPriority} with occurrence priority ${taskPriority} before cleanup`, fakeAsync(() => {
        repeatCfgs$.next([
          skipOverdueCfg('cfg-priority', '', {
            title: 'Water plants',
            priority: cfgPriority,
          }),
        ]);
        const task: Task = {
          ...DEFAULT_TASK,
          projectId: 'p1',
          title: 'Water plants',
          id: 'priority-yesterday',
          repeatCfgId: 'cfg-priority',
          created: yesterdayMs,
          dueDay: getDbDateStr(yesterdayMs),
          priority: taskPriority,
        };
        repeatableTasks$.next([
          wrapWithSubTasks(task),
          wrapWithSubTasks({
            ...task,
            id: 'priority-today',
            created: todayMs,
            dueDay: getDbDateStr(todayMs),
          }),
        ]);
        const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
        tick(3001);
        expect(getDispatchedDeleteIds()).toEqual(
          shouldDelete ? ['priority-yesterday'] : [],
        );
        sub.unsubscribe();
      }));
    }

    // Providers that push every new task (Plainspace) link each copy to its own
    // remote item; keeping those would pile them up locally and remotely
    it('reaps an overdue issue-linked instance and hands its issue to the remote delete', fakeAsync(() => {
      repeatCfgs$.next([skipOverdueCfg('cfg-issue', '', { title: 'Water plants' })]);
      const yesterdayLinked: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'issue-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-issue',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
        issueId: 'ps-yesterday',
        issueType: 'PLAINSPACE',
        issueProviderId: 'plainspace-provider',
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'issue-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-issue',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayLinked),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds()).toEqual(['issue-yesterday']);
      expect(TestBed.inject(DeletedTaskIssueSidecarService).set).toHaveBeenCalledWith([
        {
          issueId: 'ps-yesterday',
          issueType: 'PLAINSPACE',
          issueProviderId: 'plainspace-provider',
        },
      ]);

      sub.unsubscribe();
    }));

    it('keeps an overdue instance whose title differs from the template', fakeAsync(() => {
      repeatCfgs$.next([skipOverdueCfg('cfg-title', '', { title: 'Water plants' })]);
      const yesterdayEdited: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'title-yesterday',
        title: 'Water plants - balcony',
        repeatCfgId: 'cfg-title',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'title-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-title',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayEdited),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('an instance with a user-edited title must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('keeps an overdue instance whose estimate differs from the template', fakeAsync(() => {
      repeatCfgs$.next([
        skipOverdueCfg('cfg-estimate', '', {
          title: 'Water plants',
          defaultEstimate: 15 * 60 * 1000,
        }),
      ]);
      const yesterdayEdited: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'estimate-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-estimate',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
        timeEstimate: 30 * 60 * 1000,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'estimate-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-estimate',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
        timeEstimate: 15 * 60 * 1000,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayEdited),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('an instance with a user-edited estimate must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    describe('global default estimate (#10202)', () => {
      const MIN = 60 * 1000;
      const setGlobalDefaults = (defaultEstimate: number, subTasks = 0): void =>
        globalCfg$.next({
          timeTracking: {
            defaultEstimate,
            defaultEstimateSubTasks: subTasks,
          } as GlobalConfigState['timeTracking'],
        });
      // Shape the app produces: the template has no estimate, so
      // setDefaultEstimateIfNonGiven$ fills in the global default on creation.
      const instance = (id: string, createdMs: number, timeEstimate: number): Task => ({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id,
        title: 'Water plants',
        repeatCfgId: 'cfg-global-est',
        created: createdMs,
        dueDay: getDbDateStr(createdMs),
        isDone: false,
        timeSpent: 0,
        timeEstimate,
      });

      it('reaps an instance left from the last open N days ago when the global default estimate filled it', fakeAsync(() => {
        setGlobalDefaults(30 * MIN);
        repeatCfgs$.next([
          skipOverdueCfg('cfg-global-est', '', { title: 'Water plants' }),
        ]);
        const daysClosedMs = 4 * DAY_MS;
        const lastOpenedMs = todayMs - daysClosedMs;

        repeatableTasks$.next([
          wrapWithSubTasks(instance('global-est-old', lastOpenedMs, 30 * MIN)),
          wrapWithSubTasks(instance('global-est-today', todayMs, 30 * MIN)),
        ]);

        const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
        tick(3001);

        expect(getDispatchedDeleteIds())
          .withContext('an untouched instance carrying the global default is a template')
          .toEqual(['global-est-old']);

        sub.unsubscribe();
      }));

      it('still reaps a 0-estimate instance created before the global default was set', fakeAsync(() => {
        setGlobalDefaults(30 * MIN);
        repeatCfgs$.next([
          skipOverdueCfg('cfg-global-est', '', { title: 'Water plants' }),
        ]);

        repeatableTasks$.next([
          wrapWithSubTasks(instance('global-est-old', yesterdayMs, 0)),
          wrapWithSubTasks(instance('global-est-today', todayMs, 30 * MIN)),
        ]);

        const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
        tick(3001);

        expect(getDispatchedDeleteIds())
          .withContext('the template estimate itself stays valid')
          .toEqual(['global-est-old']);

        sub.unsubscribe();
      }));

      it('keeps an instance whose estimate matches neither template nor global default', fakeAsync(() => {
        setGlobalDefaults(30 * MIN);
        repeatCfgs$.next([
          skipOverdueCfg('cfg-global-est', '', { title: 'Water plants' }),
        ]);

        repeatableTasks$.next([
          wrapWithSubTasks(instance('global-est-old', yesterdayMs, 45 * MIN)),
          wrapWithSubTasks(instance('global-est-today', todayMs, 30 * MIN)),
        ]);

        const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
        tick(3001);

        expect(getDispatchedDeleteIds())
          .withContext('a user-edited estimate must be preserved')
          .toEqual([]);

        sub.unsubscribe();
      }));

      it('reaps an instance whose subtask got the global subtask default estimate', fakeAsync(() => {
        setGlobalDefaults(0, 10 * MIN);
        repeatCfgs$.next([
          skipOverdueCfg('cfg-global-est', '', {
            title: 'Water plants',
            shouldInheritSubtasks: true,
            subTaskTemplates: [{ title: 'Check soil', timeEstimate: 0, notes: '' }],
          }),
        ]);
        const withSubTask = (parent: Task): TaskWithSubTasks => ({
          ...parent,
          subTasks: [
            {
              ...DEFAULT_TASK,
              projectId: 'p1',
              id: `${parent.id}-sub`,
              title: 'Check soil',
              parentId: parent.id,
              isDone: false,
              timeSpent: 0,
              timeEstimate: 10 * MIN,
            },
          ],
        });

        repeatableTasks$.next([
          withSubTask(instance('global-est-old', yesterdayMs, 0)),
          withSubTask(instance('global-est-today', todayMs, 0)),
        ]);

        const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
        tick(3001);

        expect(getDispatchedDeleteIds())
          .withContext('an untouched subtask carrying the global default is a template')
          .toEqual(['global-est-old']);

        sub.unsubscribe();
      }));
    });

    it('keeps an overdue instance whose tags differ from the template', fakeAsync(() => {
      repeatCfgs$.next([
        skipOverdueCfg('cfg-tags', '', { title: 'Water plants', tagIds: ['tag-a'] }),
      ]);
      const yesterdayEdited: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'tags-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-tags',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
        tagIds: ['tag-a', 'tag-user-added'],
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'tags-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-tags',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
        tagIds: ['tag-a'],
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayEdited),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('an instance with user-edited tags must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('keeps an overdue instance whose subtask template was edited', fakeAsync(() => {
      repeatCfgs$.next([
        skipOverdueCfg('cfg-subtasks', '', {
          title: 'Water plants',
          shouldInheritSubtasks: true,
          subTaskTemplates: [{ title: 'Check soil', timeEstimate: 0, notes: '' }],
        }),
      ]);
      const yesterdayEdited = wrapWithSubTasks({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'subtasks-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-subtasks',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      } as Task);
      yesterdayEdited.subTasks.push({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'edited-subtask',
        title: 'Check dry soil',
        parentId: 'subtasks-yesterday',
        isDone: false,
        timeSpent: 0,
      } as Task);
      const todayInstance = wrapWithSubTasks({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'subtasks-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-subtasks',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      } as Task);
      todayInstance.subTasks.push({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'template-subtask',
        title: 'Check soil',
        parentId: 'subtasks-today',
        isDone: false,
        timeSpent: 0,
      } as Task);

      repeatableTasks$.next([yesterdayEdited, todayInstance]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('an instance with user-edited subtasks must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('deletes an overdue instance whose subtasks were only nested', fakeAsync(() => {
      const titles = ['Check soil', 'Fetch can'];
      repeatCfgs$.next([
        skipOverdueCfg('cfg-nested', '', {
          title: 'Water plants',
          shouldInheritSubtasks: true,
          subTaskTemplates: titles.map((title) => ({
            title,
            timeEstimate: 0,
            notes: '',
          })),
        }),
      ]);
      const instance = (id: string, created: number): TaskWithSubTasks => {
        const task = wrapWithSubTasks({
          ...DEFAULT_TASK,
          projectId: 'p1',
          id,
          title: 'Water plants',
          repeatCfgId: 'cfg-nested',
          created,
          dueDay: getDbDateStr(created),
        } as Task);
        titles.forEach((title, i) =>
          task.subTasks.push({
            ...DEFAULT_TASK,
            projectId: 'p1',
            id: `${id}-${i}`,
            title,
            parentId: id,
          } as Task),
        );
        return task;
      };
      const yesterdayNested = instance('nested-yesterday', yesterdayMs);
      yesterdayNested.subTasks[1] = {
        ...yesterdayNested.subTasks[1],
        nestedUnderId: yesterdayNested.subTasks[0].id,
      };

      repeatableTasks$.next([yesterdayNested, instance('nested-today', todayMs)]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('nesting alone is no edit of the template')
        .toEqual(['nested-yesterday']);

      sub.unsubscribe();
    }));

    it('keeps an overdue instance whose subtask has user metadata', fakeAsync(() => {
      repeatCfgs$.next([
        skipOverdueCfg('cfg-subtask-meta', '', {
          title: 'Water plants',
          shouldInheritSubtasks: true,
          subTaskTemplates: [{ title: 'Check soil', timeEstimate: 0, notes: '' }],
        }),
      ]);
      const yesterdayEdited = wrapWithSubTasks({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'subtask-meta-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-subtask-meta',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      } as Task);
      yesterdayEdited.subTasks.push({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'subtask-with-attachment',
        title: 'Check soil',
        parentId: 'subtask-meta-yesterday',
        isDone: false,
        timeSpent: 0,
        attachments: [{ id: 'sub-a1', type: 'LINK', path: 'https://x', title: 'x' }],
      } as Task);
      const todayInstance = wrapWithSubTasks({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'subtask-meta-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-subtask-meta',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      } as Task);
      todayInstance.subTasks.push({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'subtask-template',
        title: 'Check soil',
        parentId: 'subtask-meta-today',
        isDone: false,
        timeSpent: 0,
      } as Task);

      repeatableTasks$.next([yesterdayEdited, todayInstance]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('a parent with subtask user metadata must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it("keeps yesterday's TRACKED instance even with skipOverdue (never destroy work)", fakeAsync(() => {
      repeatCfgs$.next([skipOverdueCfg('cfg-so2')]);
      const yesterdayTracked: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'so2-yesterday',
        repeatCfgId: 'cfg-so2',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 15 * 60 * 1000,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'so2-today',
        repeatCfgId: 'cfg-so2',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayTracked),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('an instance with tracked time is preserved as overdue')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('does nothing for a single overdue instance (no newer one yet)', fakeAsync(() => {
      repeatCfgs$.next([skipOverdueCfg('cfg-so3')]);
      const onlyOverdue: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'so3-only',
        repeatCfgId: 'cfg-so3',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([wrapWithSubTasks(onlyOverdue)]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('the sole instance must not be deleted')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it("does NOT delete today's instance when a planned-ahead future instance exists", fakeAsync(() => {
      // Review finding: survivor was picked by max(created); a tomorrow instance
      // (created later) would otherwise make today's empty instance the "older"
      // one and get it deleted. Only genuinely overdue instances may be reaped.
      repeatCfgs$.next([skipOverdueCfg('cfg-fut')]);
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'fut-today',
        repeatCfgId: 'cfg-fut',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };
      const tomorrowInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'fut-tomorrow',
        repeatCfgId: 'cfg-fut',
        created: tomorrowMs,
        dueDay: getDbDateStr(tomorrowMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(todayInstance),
        wrapWithSubTasks(tomorrowInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext("today's and future instances are never reaped")
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('keeps an overdue instance whose notes differ from the template', fakeAsync(() => {
      repeatCfgs$.next([skipOverdueCfg('cfg-notes', 'template note')]);
      const yesterdayEdited: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'notes-yesterday',
        repeatCfgId: 'cfg-notes',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
        notes: 'I jotted something here',
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'notes-today',
        repeatCfgId: 'cfg-notes',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
        notes: 'template note',
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayEdited),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('an instance the user added notes to must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('keeps an overdue instance with attachments', fakeAsync(() => {
      repeatCfgs$.next([skipOverdueCfg('cfg-att')]);
      const yesterdayWithAttachment: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'att-yesterday',
        repeatCfgId: 'cfg-att',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
        attachments: [{ id: 'a1', type: 'LINK', path: 'https://x', title: 'x' }],
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'att-today',
        repeatCfgId: 'cfg-att',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayWithAttachment),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('an instance with an attachment must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('keeps an overdue instance whose subtask was completed by the user', fakeAsync(() => {
      repeatCfgs$.next([
        skipOverdueCfg('cfg-sub-done', '', {
          title: 'Water plants',
          shouldInheritSubtasks: true,
          subTaskTemplates: [{ title: 'Check soil', timeEstimate: 0, notes: '' }],
        }),
      ]);
      const yesterdayWithDoneSub = wrapWithSubTasks({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'sub-done-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-sub-done',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      } as Task);
      // Title/notes/estimate match the template — only difference is the user
      // marked the subtask done. hasSubtaskProgress upstream of the unmodified
      // gate must keep the parent alive.
      yesterdayWithDoneSub.subTasks.push({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'done-subtask',
        title: 'Check soil',
        parentId: 'sub-done-yesterday',
        isDone: true,
        timeSpent: 0,
      } as Task);
      const todayInstance = wrapWithSubTasks({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'sub-done-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-sub-done',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      } as Task);
      todayInstance.subTasks.push({
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'today-subtask',
        title: 'Check soil',
        parentId: 'sub-done-today',
        isDone: false,
        timeSpent: 0,
      } as Task);

      repeatableTasks$.next([yesterdayWithDoneSub, todayInstance]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('a parent with a completed subtask must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('keeps an overdue instance the user moved to a different project', fakeAsync(() => {
      // cfg has no projectId → the "did the user move it?" check falls back
      // to comparing against the newest instance's projectId. Moving the older
      // instance must look like a user edit and be preserved.
      repeatCfgs$.next([skipOverdueCfg('cfg-moved', '', { title: 'Water plants' })]);
      const yesterdayMoved: Task = {
        ...DEFAULT_TASK,
        projectId: 'p2',
        id: 'moved-yesterday',
        title: 'Water plants',
        repeatCfgId: 'cfg-moved',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'moved-today',
        title: 'Water plants',
        repeatCfgId: 'cfg-moved',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayMoved),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('an instance moved to a different project must be preserved')
        .toEqual([]);

      sub.unsubscribe();
    }));

    it('does not touch instances of configs WITHOUT skipOverdue (#7718 still holds)', fakeAsync(() => {
      // cfg present but skipOverdue is false -> default behavior, keep overdue
      repeatCfgs$.next([
        {
          ...DEFAULT_TASK_REPEAT_CFG,
          id: 'cfg-plain',
          skipOverdue: false,
        } as TaskRepeatCfg,
      ]);
      const yesterdayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'plain-yesterday',
        repeatCfgId: 'cfg-plain',
        created: yesterdayMs,
        dueDay: getDbDateStr(yesterdayMs),
        isDone: false,
        timeSpent: 0,
      };
      const todayInstance: Task = {
        ...DEFAULT_TASK,
        projectId: 'p1',
        id: 'plain-today',
        repeatCfgId: 'cfg-plain',
        created: todayMs,
        dueDay: getDbDateStr(todayMs),
        isDone: false,
        timeSpent: 0,
      };

      repeatableTasks$.next([
        wrapWithSubTasks(yesterdayInstance),
        wrapWithSubTasks(todayInstance),
      ]);

      const sub = effects.cleanupDuplicateRepeatInstances$.subscribe();
      tick(3001);

      expect(getDispatchedDeleteIds())
        .withContext('without skipOverdue the previous-day instance must survive')
        .toEqual([]);

      sub.unsubscribe();
    }));
  });
});

import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { ArchiveService, ARCHIVE_ALL_YOUNG_TO_OLD_THRESHOLD } from './archive.service';
import { flushYoungToOld } from './store/archive.actions';
import { TimeTrackingActions } from '../time-tracking/store/time-tracking.actions';
import { TaskWithSubTasks } from '../tasks/task.model';
import { ArchiveDbAdapter } from '../../core/persistence/archive-db-adapter.service';
import { DateService } from '../../core/date/date.service';
import { of } from 'rxjs';
import { ArchiveModel } from './archive.model';

describe('ArchiveService', () => {
  let service: ArchiveService;
  let mockStore: jasmine.SpyObj<Store>;
  let mockArchiveDbAdapter: jasmine.SpyObj<ArchiveDbAdapter>;

  const createEmptyArchive = (lastTimeTrackingFlush: number = 0): ArchiveModel => ({
    task: { ids: [], entities: {} },
    timeTracking: { project: {}, tag: {} },
    lastTimeTrackingFlush,
  });

  const ONE_DAY_MS = 1000 * 60 * 60 * 24;

  const createMockTask = (
    id: string,
    overrides: Partial<TaskWithSubTasks> = {},
  ): TaskWithSubTasks =>
    ({
      id,
      title: `Task ${id}`,
      isDone: true,
      doneOn: Date.now() - ONE_DAY_MS,
      subTaskIds: [],
      tagIds: [],
      timeSpentOnDay: {},
      timeSpent: 0,
      timeEstimate: 0,
      ...overrides,
    }) as TaskWithSubTasks;

  beforeEach(() => {
    mockStore = jasmine.createSpyObj('Store', ['dispatch', 'select']);
    // Mock store.select to return time tracking state
    mockStore.select.and.returnValue(of({ project: {}, tag: {} }));

    mockArchiveDbAdapter = jasmine.createSpyObj('ArchiveDbAdapter', [
      'loadArchiveYoung',
      'loadArchiveOld',
      'saveArchiveYoung',
      'saveArchiveOld',
      'saveArchivesAtomic',
    ]);

    TestBed.configureTestingModule({
      providers: [
        ArchiveService,
        { provide: Store, useValue: mockStore },
        { provide: ArchiveDbAdapter, useValue: mockArchiveDbAdapter },
      ],
    });

    service = TestBed.inject(ArchiveService);

    // Default mock returns
    mockArchiveDbAdapter.loadArchiveYoung.and.returnValue(
      Promise.resolve(createEmptyArchive()),
    );
    mockArchiveDbAdapter.loadArchiveOld.and.returnValue(
      Promise.resolve(createEmptyArchive()),
    );
    mockArchiveDbAdapter.saveArchiveYoung.and.returnValue(Promise.resolve());
    mockArchiveDbAdapter.saveArchiveOld.and.returnValue(Promise.resolve());
    mockArchiveDbAdapter.saveArchivesAtomic.and.returnValue(Promise.resolve());
  });

  describe('moveTasksToArchiveAndFlushArchiveIfDue', () => {
    it('should save tasks to archiveYoung', async () => {
      const tasks = [createMockTask('task-1')];

      await service.moveTasksToArchiveAndFlushArchiveIfDue(tasks);

      expect(mockArchiveDbAdapter.saveArchiveYoung).toHaveBeenCalled();
      const saveCall = mockArchiveDbAdapter.saveArchiveYoung.calls.first();
      const savedData = saveCall.args[0];
      expect(savedData.task.ids).toContain('task-1');
    });

    it('should serialize concurrent task archive mutations without dropping either task', async () => {
      let archiveYoung = createEmptyArchive(Date.now());
      let releaseFirstSave: (() => void) | undefined;
      let firstSaveStarted: (() => void) | undefined;
      const firstSaveStartedPromise = new Promise<void>((resolve) => {
        firstSaveStarted = resolve;
      });
      const firstSaveGate = new Promise<void>((resolve) => {
        releaseFirstSave = resolve;
      });

      mockArchiveDbAdapter.loadArchiveYoung.and.callFake(async () => archiveYoung);
      mockArchiveDbAdapter.loadArchiveOld.and.callFake(async () =>
        createEmptyArchive(Date.now()),
      );
      mockArchiveDbAdapter.saveArchiveYoung.and.callFake(async (nextArchive) => {
        if (mockArchiveDbAdapter.saveArchiveYoung.calls.count() === 1) {
          firstSaveStarted?.();
          await firstSaveGate;
        }
        archiveYoung = nextArchive;
      });

      const first = service.moveTasksToArchiveAndFlushArchiveIfDue([
        createMockTask('task-a'),
      ]);
      await firstSaveStartedPromise;
      const second = service.moveTasksToArchiveAndFlushArchiveIfDue([
        createMockTask('task-b'),
      ]);

      // The second read must wait for the first write to commit.
      await Promise.resolve();
      expect(mockArchiveDbAdapter.loadArchiveYoung).toHaveBeenCalledTimes(1);

      releaseFirstSave?.();
      await Promise.all([first, second]);

      expect(archiveYoung.task.ids).toEqual(['task-a', 'task-b']);
      expect(Object.keys(archiveYoung.task.entities).sort()).toEqual([
        'task-a',
        'task-b',
      ]);
    });

    it('should replace a stale archived task on retry and keep ids deduped and sorted', async () => {
      const staleTask = createMockTask('task-b', {
        title: 'Stale archived title',
        timeSpent: 1,
      });
      const otherTask = createMockTask('task-a');
      mockArchiveDbAdapter.loadArchiveYoung.and.returnValue(
        Promise.resolve({
          ...createEmptyArchive(),
          task: {
            ids: ['task-b', 'task-a', 'task-b'],
            entities: {
              [otherTask.id]: otherTask,
              [staleTask.id]: staleTask,
            },
          },
        }),
      );
      mockArchiveDbAdapter.loadArchiveOld.and.returnValue(
        Promise.resolve(createEmptyArchive(Date.now() - 1000)),
      );
      const retriedTask = createMockTask('task-b', {
        title: 'Newest active title',
        timeSpent: 42,
      });

      await service.moveTasksToArchiveAndFlushArchiveIfDue([retriedTask]);

      const savedTaskState =
        mockArchiveDbAdapter.saveArchiveYoung.calls.first().args[0].task;
      expect(savedTaskState.ids).toEqual(['task-a', 'task-b']);
      expect(savedTaskState.entities['task-b']!.title).toBe('Newest active title');
      expect(savedTaskState.entities['task-b']!.timeSpent).toBe(42);
    });

    it('should dispatch updateWholeState for time tracking', async () => {
      const tasks = [createMockTask('task-1')];

      await service.moveTasksToArchiveAndFlushArchiveIfDue(tasks);

      expect(mockStore.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({ type: TimeTrackingActions.updateWholeState.type }),
      );
    });

    describe('when flush is NOT due', () => {
      beforeEach(() => {
        // Set lastTimeTrackingFlush to recent time (less than threshold)
        mockArchiveDbAdapter.loadArchiveOld.and.returnValue(
          Promise.resolve(createEmptyArchive(Date.now() - 1000)), // 1 second ago
        );
      });

      it('should NOT perform flush to archiveOld', async () => {
        const tasks = [createMockTask('task-1')];

        await service.moveTasksToArchiveAndFlushArchiveIfDue(tasks);

        // Should only save once (for the tasks), not for the flush
        expect(mockArchiveDbAdapter.saveArchiveYoung).toHaveBeenCalledTimes(1);
        expect(mockArchiveDbAdapter.saveArchiveOld).not.toHaveBeenCalled();
      });

      it('should NOT dispatch flushYoungToOld action', async () => {
        const tasks = [createMockTask('task-1')];

        await service.moveTasksToArchiveAndFlushArchiveIfDue(tasks);

        expect(mockStore.dispatch).not.toHaveBeenCalledWith(
          jasmine.objectContaining({ type: flushYoungToOld.type }),
        );
      });
    });

    describe('when flush IS due', () => {
      const oldFlushTime = Date.now() - ARCHIVE_ALL_YOUNG_TO_OLD_THRESHOLD - 1000;

      beforeEach(() => {
        // Set lastTimeTrackingFlush to old time (more than threshold)
        mockArchiveDbAdapter.loadArchiveOld.and.returnValue(
          Promise.resolve(createEmptyArchive(oldFlushTime)),
        );
      });

      it('should never persist a state that holds a rotated task in neither archive', async () => {
        // Each recorded state is what a reopened app would find if it was
        // closed right after that write.
        const thirtyDaysMs = 30 * ONE_DAY_MS;
        const rotatedTask = createMockTask('rotated-task', {
          doneOn: Date.now() - thirtyDaysMs,
        });
        const disk: { young: ArchiveModel; old: ArchiveModel } = {
          young: {
            ...createEmptyArchive(),
            task: { ids: [rotatedTask.id], entities: { [rotatedTask.id]: rotatedTask } },
          },
          old: createEmptyArchive(oldFlushTime),
        };
        const persistedStates: (typeof disk)[] = [];
        mockArchiveDbAdapter.loadArchiveYoung.and.callFake(async () => disk.young);
        mockArchiveDbAdapter.loadArchiveOld.and.callFake(async () => disk.old);
        mockArchiveDbAdapter.saveArchiveYoung.and.callFake(async (young) => {
          disk.young = young;
          persistedStates.push({ ...disk });
        });
        mockArchiveDbAdapter.saveArchiveOld.and.callFake(async (old) => {
          disk.old = old;
          persistedStates.push({ ...disk });
        });
        mockArchiveDbAdapter.saveArchivesAtomic.and.callFake(async (young, old) => {
          disk.young = young;
          disk.old = old;
          persistedStates.push({ ...disk });
        });

        await service.moveTasksToArchiveAndFlushArchiveIfDue([createMockTask('task-1')]);

        expect(disk.old.task.entities['rotated-task']).toBeDefined();
        const statesMissingTask = persistedStates.filter(
          (state) =>
            !state.young.task.entities['rotated-task'] &&
            !state.old.task.entities['rotated-task'],
        );
        expect(statesMissingTask.length).toBe(0);
      });

      it('should save to archiveOld during flush (before dispatch can happen)', async () => {
        const tasks = [createMockTask('task-1')];

        await service.moveTasksToArchiveAndFlushArchiveIfDue(tasks);

        // The key behavior: the archives were saved, meaning flush happened
        // synchronously before the method returned (and before dispatch could
        // cause any async effects)
        expect(mockArchiveDbAdapter.saveArchivesAtomic).toHaveBeenCalledTimes(1);
      });

      it('should save both archives in one atomic write during flush', async () => {
        const tasks = [createMockTask('task-1')];

        await service.moveTasksToArchiveAndFlushArchiveIfDue(tasks);

        // archiveYoung.save is only the task write; the flush is one atomic write
        expect(mockArchiveDbAdapter.saveArchiveYoung).toHaveBeenCalledTimes(1);
        expect(mockArchiveDbAdapter.saveArchiveOld).not.toHaveBeenCalled();
        expect(mockArchiveDbAdapter.saveArchivesAtomic).toHaveBeenCalledTimes(1);
      });

      it('should dispatch flushYoungToOld action AFTER saves complete', async () => {
        const tasks = [createMockTask('task-1')];

        await service.moveTasksToArchiveAndFlushArchiveIfDue(tasks);

        expect(mockStore.dispatch).toHaveBeenCalledWith(
          jasmine.objectContaining({ type: flushYoungToOld.type }),
        );
      });

      it('should dispatch flushYoungToOld action with timestamp', async () => {
        const tasks = [createMockTask('task-1')];

        await service.moveTasksToArchiveAndFlushArchiveIfDue(tasks);

        // Verify flushYoungToOld was dispatched with a timestamp property
        expect(mockStore.dispatch).toHaveBeenCalledWith(
          jasmine.objectContaining({
            type: flushYoungToOld.type,
            timestamp: jasmine.any(Number),
          }),
        );
      });

      it('should set lastTimeTrackingFlush on saved archives', async () => {
        const tasks = [createMockTask('task-1')];

        await service.moveTasksToArchiveAndFlushArchiveIfDue(tasks);

        const [archiveYoung, archiveOld] =
          mockArchiveDbAdapter.saveArchivesAtomic.calls.first().args;
        expect(archiveYoung.lastTimeTrackingFlush).toBeDefined();
        expect(archiveOld.lastTimeTrackingFlush).toBeDefined();
      });
    });

    it('should keep undone subtasks of a done parent undone (#11720)', async () => {
      const parentDoneOn = Date.now() - ONE_DAY_MS;
      const doneSub = createMockTask('sub-done', {
        parentId: 'task-1',
        doneOn: parentDoneOn - 1000,
      });
      const undoneSub = createMockTask('sub-undone', {
        parentId: 'task-1',
        isDone: false,
        doneOn: undefined,
      });
      const parentTask = createMockTask('task-1', {
        doneOn: parentDoneOn,
        subTaskIds: ['sub-done', 'sub-undone'],
        subTasks: [doneSub, undoneSub],
      });

      await service.moveTasksToArchiveAndFlushArchiveIfDue([parentTask]);

      const saved =
        mockArchiveDbAdapter.saveArchiveYoung.calls.mostRecent().args[0].task.entities;
      expect(saved['task-1']!.isDone).toBe(true);
      expect(saved['sub-done']!.isDone).toBe(true);
      expect(saved['sub-done']!.doneOn).toBe(parentDoneOn - 1000);
      expect(saved['sub-undone']!.isDone).toBe(false);
      expect(saved['sub-undone']!.doneOn).toBeUndefined();
    });

    it('should do nothing if no tasks provided', async () => {
      await service.moveTasksToArchiveAndFlushArchiveIfDue([]);

      expect(mockArchiveDbAdapter.saveArchiveYoung).not.toHaveBeenCalled();
      expect(mockStore.dispatch).not.toHaveBeenCalled();
    });

    describe('error handling during flush', () => {
      const oldFlushTime = Date.now() - ARCHIVE_ALL_YOUNG_TO_OLD_THRESHOLD - 1000;

      beforeEach(() => {
        // Set up conditions for flush to be triggered
        mockArchiveDbAdapter.loadArchiveOld.and.returnValue(
          Promise.resolve(createEmptyArchive(oldFlushTime)),
        );
      });

      // The IndexedDB transaction rolls back both archives itself, so the
      // service only has to propagate the error and skip the dispatch.
      it('should re-throw and NOT dispatch flushYoungToOld if the atomic save fails', async () => {
        const tasks = [createMockTask('task-1')];

        mockArchiveDbAdapter.saveArchivesAtomic.and.returnValue(
          Promise.reject(new Error('Original flush error')),
        );

        await expectAsync(
          service.moveTasksToArchiveAndFlushArchiveIfDue(tasks),
        ).toBeRejectedWithError('Original flush error');

        expect(mockStore.dispatch).not.toHaveBeenCalledWith(
          jasmine.objectContaining({ type: flushYoungToOld.type }),
        );
      });
    });
  });

  describe('writeTasksToArchiveForRemoteSync', () => {
    it('should replace a stale archived task on remote retry and keep ids deduped and sorted', async () => {
      const staleTask = createMockTask('task-b', {
        title: 'Stale remote title',
        timeSpent: 1,
      });
      const otherTask = createMockTask('task-a');
      mockArchiveDbAdapter.loadArchiveYoung.and.returnValue(
        Promise.resolve({
          ...createEmptyArchive(),
          task: {
            ids: ['task-b', 'task-a', 'task-b'],
            entities: {
              [otherTask.id]: otherTask,
              [staleTask.id]: staleTask,
            },
          },
        }),
      );
      const retriedTask = createMockTask('task-b', {
        title: 'Newest remote title',
        timeSpent: 84,
      });

      await service.writeTasksToArchiveForRemoteSync([retriedTask]);

      const savedTaskState =
        mockArchiveDbAdapter.saveArchiveYoung.calls.mostRecent().args[0].task;
      expect(savedTaskState.ids).toEqual(['task-a', 'task-b']);
      expect(savedTaskState.entities['task-b']!.title).toBe('Newest remote title');
      expect(savedTaskState.entities['task-b']!.timeSpent).toBe(84);
    });

    it('should leave the archive unchanged when a duplicate archive op replays (#10102)', async () => {
      let archiveYoung = createEmptyArchive();
      mockArchiveDbAdapter.loadArchiveYoung.and.callFake(async () => archiveYoung);
      mockArchiveDbAdapter.saveArchiveYoung.and.callFake(async (next) => {
        archiveYoung = next;
      });
      const tasks = [createMockTask('task-a'), createMockTask('task-b')];

      await service.writeTasksToArchiveForRemoteSync(tasks);
      const afterFirstCopy = archiveYoung;
      await service.writeTasksToArchiveForRemoteSync(tasks);

      expect(archiveYoung).toEqual(afterFirstCopy);
      expect(archiveYoung.task.ids).toEqual(['task-a', 'task-b']);
    });

    it('should keep undone subtasks undone when replaying a remote archive op (#11720)', async () => {
      const undoneSub = createMockTask('sub-undone', {
        parentId: 'task-1',
        isDone: false,
        doneOn: undefined,
      });
      const parentTask = createMockTask('task-1', {
        subTaskIds: ['sub-undone'],
        subTasks: [undoneSub],
      });

      await service.writeTasksToArchiveForRemoteSync([parentTask]);

      const saved =
        mockArchiveDbAdapter.saveArchiveYoung.calls.mostRecent().args[0].task.entities;
      expect(saved['task-1']!.isDone).toBe(true);
      expect(saved['sub-undone']!.isDone).toBe(false);
      expect(saved['sub-undone']!.doneOn).toBeUndefined();
    });

    it('should ignore malformed tasks without valid ids', async () => {
      const invalidTask = {
        title: 'Invalid task',
        subTasks: [],
      } as unknown as TaskWithSubTasks;

      await service.writeTasksToArchiveForRemoteSync([invalidTask]);

      expect(mockArchiveDbAdapter.saveArchiveYoung).not.toHaveBeenCalled();
    });

    it('should drop malformed subtasks before persisting archive data', async () => {
      const invalidSubTask = { title: 'Invalid subtask' } as unknown as TaskWithSubTasks;
      const parentTask = createMockTask('task-1', {
        subTaskIds: ['sub-1'],
        subTasks: [invalidSubTask as any],
      });

      await service.writeTasksToArchiveForRemoteSync([parentTask]);

      expect(mockArchiveDbAdapter.saveArchiveYoung).toHaveBeenCalled();
      const savedData = mockArchiveDbAdapter.saveArchiveYoung.calls.mostRecent().args[0];
      expect(savedData.task.ids).toEqual(['task-1']);
      expect(Object.keys(savedData.task.entities)).toEqual(['task-1']);
      expect(savedData.task.entities['task-1']!.subTaskIds).toEqual([]);
    });

    it('should sync subTaskIds with surviving subtasks when some are dropped', async () => {
      // If a subtask is dropped because its id is invalid, the parent's subTaskIds
      // must drop the same reference so the archived parent doesn't carry a
      // dangling id that would re-surface on restore / remote sync.
      const validSubTask = createMockTask('sub-ok', { parentId: 'task-1' });
      const invalidSubTask = {
        title: 'broken',
        subTasks: [],
      } as unknown as TaskWithSubTasks;
      const parentTask = createMockTask('task-1', {
        subTaskIds: ['sub-ok', 'sub-broken'],
        subTasks: [validSubTask, invalidSubTask as any],
      });

      await service.writeTasksToArchiveForRemoteSync([parentTask]);

      expect(mockArchiveDbAdapter.saveArchiveYoung).toHaveBeenCalled();
      const savedData = mockArchiveDbAdapter.saveArchiveYoung.calls.mostRecent().args[0];
      const savedParent = savedData.task.entities['task-1'];
      expect(savedParent).toBeDefined();
      expect(savedParent!.subTaskIds).toEqual(['sub-ok']);
    });
  });

  // Between midnight and a later start of the next day, the app is still on the
  // day before. Archiving that day while it is being tracked made the next tick
  // start it again, which replaced the real start time.
  describe('time tracking after midnight, before the next day starts', () => {
    const LOGICAL_TODAY = '2026-12-21';
    const DAY_BEFORE = '2026-12-20';
    const entry = { s: 1, e: 2 };

    beforeEach(() => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(2026, 11, 22, 0, 30));
      TestBed.inject(DateService).setStartOfNextDayDiff('04:00');
      const days = { [LOGICAL_TODAY]: entry, [DAY_BEFORE]: entry };
      mockStore.select.and.returnValue(of({ project: { p1: days }, tag: { t1: days } }));
    });

    afterEach(() => jasmine.clock().uninstall());

    const expectOnlyDayBeforeArchived = (): void => {
      const kept = { [LOGICAL_TODAY]: entry };
      const moved = { [DAY_BEFORE]: entry };
      expect(
        mockArchiveDbAdapter.saveArchiveYoung.calls.first().args[0].timeTracking,
      ).toEqual({ project: { p1: moved }, tag: { t1: moved } });
      expect(mockStore.dispatch).toHaveBeenCalledWith(
        TimeTrackingActions.updateWholeState({
          newState: { project: { p1: kept }, tag: { t1: kept } },
        }),
      );
    };

    it('should keep the logical day active when finishing the day', async () => {
      await service.moveTasksToArchiveAndFlushArchiveIfDue([createMockTask('task-1')]);
      expectOnlyDayBeforeArchived();
    });

    it('should keep the logical day active when receiving a finished day', async () => {
      await service.writeTasksToArchiveForRemoteSync([createMockTask('task-1')]);
      expectOnlyDayBeforeArchived();
    });
  });
});

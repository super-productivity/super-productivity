import { TestBed } from '@angular/core/testing';
import {
  ArchiveOperationHandler,
  isArchiveAffectingAction,
} from './archive-operation-handler.service';
import { PersistentAction } from '../core/persistent-action.interface';
import { TaskArchiveService } from '../../features/archive/task-archive.service';
import { Task } from '../../features/tasks/task.model';
import { ArchiveModel } from '../../features/archive/archive.model';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { deleteTag, deleteTags } from '../../features/tag/store/tag.actions';
import { TimeTrackingService } from '../../features/time-tracking/time-tracking.service';
import { ArchiveDbAdapter } from '../../core/persistence/archive-db-adapter.service';
import { LockService } from '../sync/lock.service';
import { provideMockStore } from '@ngrx/store/testing';
import { selectAllTagIds } from '../../features/tag/store/tag.reducer';

describe('isArchiveAffectingAction', () => {
  it('should return true for restoreTask action', () => {
    const action = { type: TaskSharedActions.restoreTask.type };
    expect(isArchiveAffectingAction(action)).toBe(true);
  });

  it('should return true for deleteProject action', () => {
    const action = { type: TaskSharedActions.deleteProject.type };
    expect(isArchiveAffectingAction(action)).toBe(true);
  });

  it('should return true for deleteTag action', () => {
    const action = { type: deleteTag.type };
    expect(isArchiveAffectingAction(action)).toBe(true);
  });

  it('should return true for deleteTags action', () => {
    const action = { type: deleteTags.type };
    expect(isArchiveAffectingAction(action)).toBe(true);
  });

  it('should return true for deleteTaskRepeatCfg action', () => {
    const action = { type: TaskSharedActions.deleteTaskRepeatCfg.type };
    expect(isArchiveAffectingAction(action)).toBe(true);
  });

  it('should return true for deleteIssueProvider action', () => {
    const action = { type: TaskSharedActions.deleteIssueProvider.type };
    expect(isArchiveAffectingAction(action)).toBe(true);
  });

  it('should return true for deleteIssueProviders action', () => {
    const action = { type: TaskSharedActions.deleteIssueProviders.type };
    expect(isArchiveAffectingAction(action)).toBe(true);
  });

  it('should return false for non-archive-affecting actions', () => {
    const action = { type: '[Task] Update Task' };
    expect(isArchiveAffectingAction(action)).toBe(false);
  });

  it('should return false for addTask action', () => {
    const action = { type: TaskSharedActions.addTask.type };
    expect(isArchiveAffectingAction(action)).toBe(false);
  });
});

describe('ArchiveOperationHandler', () => {
  let service: ArchiveOperationHandler;
  let mockTaskArchiveService: jasmine.SpyObj<TaskArchiveService>;
  let mockArchiveDbAdapter: jasmine.SpyObj<ArchiveDbAdapter>;
  let mockTimeTrackingService: jasmine.SpyObj<TimeTrackingService>;
  let mockLockService: jasmine.SpyObj<LockService>;

  const createMockTask = (id: string, subTaskIds: string[] = []): Task =>
    ({
      id,
      title: `Task ${id}`,
      subTaskIds,
    }) as Task;

  const createEmptyArchiveModel = (): ArchiveModel => ({
    task: { ids: [], entities: {} },
    timeTracking: { project: {}, tag: {} },
    lastTimeTrackingFlush: 0,
  });

  beforeEach(() => {
    mockTaskArchiveService = jasmine.createSpyObj('TaskArchiveService', [
      'deleteTasks',
      'updateTask',
      'updateTasks',
      'hasTask',
      'hasTasksBatch',
      'removeAllArchiveTasksForProject',
      'removeTagsFromAllTasks',
      'removeRepeatCfgFromArchiveTasks',
      'unlinkIssueProviderFromArchiveTasks',
    ]);
    mockTaskArchiveService.hasTasksBatch.and.returnValue(Promise.resolve(new Map()));
    mockTimeTrackingService = jasmine.createSpyObj('TimeTrackingService', [
      'cleanupDataEverywhereForProject',
      'cleanupArchiveDataForTag',
    ]);
    mockLockService = jasmine.createSpyObj('LockService', ['request']);
    mockLockService.request.and.callFake(
      <T>(_lockName: string, callback: () => Promise<T>): Promise<T> => callback(),
    );
    mockArchiveDbAdapter = jasmine.createSpyObj('ArchiveDbAdapter', [
      'loadArchiveYoung',
      'loadArchiveOld',
      'saveArchiveYoung',
      'saveArchiveOld',
      'saveArchivesAtomic',
    ]);
    // Default returns for ArchiveDbAdapter
    mockArchiveDbAdapter.loadArchiveYoung.and.returnValue(
      Promise.resolve(createEmptyArchiveModel()),
    );
    mockArchiveDbAdapter.loadArchiveOld.and.returnValue(
      Promise.resolve(createEmptyArchiveModel()),
    );
    mockArchiveDbAdapter.saveArchiveYoung.and.returnValue(Promise.resolve());
    mockArchiveDbAdapter.saveArchiveOld.and.returnValue(Promise.resolve());
    mockArchiveDbAdapter.saveArchivesAtomic.and.returnValue(Promise.resolve());

    // Set up default resolved promises
    mockTaskArchiveService.deleteTasks.and.returnValue(Promise.resolve());
    mockTaskArchiveService.updateTask.and.returnValue(Promise.resolve());
    // By default, assume task is in archive (for updateTask tests)
    mockTaskArchiveService.hasTask.and.returnValue(Promise.resolve(true));
    mockTaskArchiveService.removeAllArchiveTasksForProject.and.returnValue(
      Promise.resolve(),
    );
    mockTaskArchiveService.removeTagsFromAllTasks.and.returnValue(Promise.resolve());
    mockTaskArchiveService.removeRepeatCfgFromArchiveTasks.and.returnValue(
      Promise.resolve(),
    );
    mockTaskArchiveService.unlinkIssueProviderFromArchiveTasks.and.returnValue(
      Promise.resolve(),
    );
    mockTimeTrackingService.cleanupDataEverywhereForProject.and.returnValue(
      Promise.resolve(),
    );
    mockTimeTrackingService.cleanupArchiveDataForTag.and.returnValue(Promise.resolve());

    TestBed.configureTestingModule({
      providers: [
        ArchiveOperationHandler,
        { provide: TaskArchiveService, useValue: mockTaskArchiveService },
        { provide: ArchiveDbAdapter, useValue: mockArchiveDbAdapter },
        { provide: TimeTrackingService, useValue: mockTimeTrackingService },
        { provide: LockService, useValue: mockLockService },
        provideMockStore({
          selectors: [{ selector: selectAllTagIds, value: ['tag-kept'] }],
        }),
      ],
    });

    // Get the service through TestBed to use proper DI
    service = TestBed.inject(ArchiveOperationHandler);
  });

  describe('local operation queue', () => {
    const createLocalRestoreAction = (taskId: string): PersistentAction =>
      ({
        type: TaskSharedActions.restoreTask.type,
        task: createMockTask(taskId),
        subTasks: [],
        meta: { isPersistent: true },
      }) as unknown as PersistentAction;

    const createDeferred = (): { promise: Promise<void>; resolve: () => void } => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));
      return { promise, resolve };
    };

    it('should run enqueued operations one at a time, in order', async () => {
      const first = createDeferred();
      mockTaskArchiveService.deleteTasks.and.callFake((taskIds: string[]) =>
        taskIds[0] === 'task-1' ? first.promise : Promise.resolve(),
      );

      const firstRun = service.enqueueLocalOperation(createLocalRestoreAction('task-1'));
      const secondRun = service.enqueueLocalOperation(createLocalRestoreAction('task-2'));
      await new Promise((resolve) => setTimeout(resolve));

      expect(mockTaskArchiveService.deleteTasks.calls.allArgs()).toEqual([[['task-1']]]);

      first.resolve();
      await Promise.all([firstRun, secondRun]);

      expect(mockTaskArchiveService.deleteTasks.calls.allArgs()).toEqual([
        [['task-1']],
        [['task-2']],
      ]);
    });

    it('should settle only after every operation enqueued so far has finished', async () => {
      const removal = createDeferred();
      mockTaskArchiveService.deleteTasks.and.returnValue(removal.promise);
      let isSettled = false;

      void service.enqueueLocalOperation(createLocalRestoreAction('task-1'));
      const settled = service.whenLocalOperationsSettled().then(() => {
        isSettled = true;
      });
      await new Promise((resolve) => setTimeout(resolve));

      expect(isSettled).toBe(false);

      removal.resolve();
      await settled;

      expect(isSettled).toBe(true);
    });

    it('should reject only the failing operation and keep the queue running', async () => {
      mockTaskArchiveService.deleteTasks.and.callFake((taskIds: string[]) =>
        taskIds[0] === 'task-1'
          ? Promise.reject(new Error('Archive write failed'))
          : Promise.resolve(),
      );

      const failingRun = service.enqueueLocalOperation(
        createLocalRestoreAction('task-1'),
      );
      const nextRun = service.enqueueLocalOperation(createLocalRestoreAction('task-2'));

      await expectAsync(failingRun).toBeRejectedWithError('Archive write failed');
      await expectAsync(nextRun).toBeResolved();
      await expectAsync(service.whenLocalOperationsSettled()).toBeResolved();
      expect(mockTaskArchiveService.deleteTasks).toHaveBeenCalledWith(['task-2']);
    });
  });

  describe('handleOperation', () => {
    describe('restoreTask action', () => {
      it('should delete task and subtasks from archive', async () => {
        const subTask1 = createMockTask('subtask-1');
        const subTask2 = createMockTask('subtask-2');
        const task = createMockTask('task-1', ['subtask-1', 'subtask-2']);

        const action = {
          type: TaskSharedActions.restoreTask.type,
          task,
          subTasks: [subTask1, subTask2],
          meta: { isPersistent: true, isRemote: true },
        } as unknown as PersistentAction;

        await service.handleOperation(action);

        expect(mockTaskArchiveService.deleteTasks).toHaveBeenCalledWith([
          'task-1',
          'subtask-1',
          'subtask-2',
        ]);
      });

      it('should delete only parent task when no subtasks', async () => {
        const task = createMockTask('task-1', []);

        const action = {
          type: TaskSharedActions.restoreTask.type,
          task,
          subTasks: [],
          meta: { isPersistent: true, isRemote: true },
        } as unknown as PersistentAction;

        await service.handleOperation(action);

        expect(mockTaskArchiveService.deleteTasks).toHaveBeenCalledWith(['task-1']);
      });
    });

    describe('deleteProject action', () => {
      it('should NOT pass isIgnoreDBLock for local operations', async () => {
        const action = {
          type: TaskSharedActions.deleteProject.type,
          projectId: 'project-1',
          noteIds: [],
          allTaskIds: ['task-1'],
          meta: { isPersistent: true, isRemote: false },
        } as unknown as PersistentAction;

        await service.handleOperation(action);

        expect(
          mockTaskArchiveService.removeAllArchiveTasksForProject,
        ).toHaveBeenCalledWith('project-1');
      });
    });

    describe('deleteTag action', () => {
      it('should NOT pass isIgnoreDBLock for local operations', async () => {
        const action = {
          type: deleteTag.type,
          id: 'tag-1',
          meta: { isPersistent: true, isRemote: false },
        } as unknown as PersistentAction;

        await service.handleOperation(action);

        expect(mockTaskArchiveService.removeTagsFromAllTasks).toHaveBeenCalledWith([
          'tag-1',
        ]);
      });
    });

    describe('deleteTaskRepeatCfg action', () => {
      it('should NOT pass isIgnoreDBLock for local operations', async () => {
        const action = {
          type: TaskSharedActions.deleteTaskRepeatCfg.type,
          taskRepeatCfgId: 'repeat-cfg-1',
          meta: { isPersistent: true, isRemote: false },
        } as unknown as PersistentAction;

        await service.handleOperation(action);

        expect(
          mockTaskArchiveService.removeRepeatCfgFromArchiveTasks,
        ).toHaveBeenCalledWith('repeat-cfg-1');
      });
    });

    describe('deleteIssueProvider action', () => {
      it('should NOT pass isIgnoreDBLock for local operations', async () => {
        const action = {
          type: TaskSharedActions.deleteIssueProvider.type,
          issueProviderId: 'provider-1',
          taskIdsToUnlink: ['task-1'],
          meta: { isPersistent: true, isRemote: false },
        } as unknown as PersistentAction;

        await service.handleOperation(action);

        expect(
          mockTaskArchiveService.unlinkIssueProviderFromArchiveTasks,
        ).toHaveBeenCalledWith('provider-1');
      });
    });

    describe('deleteIssueProviders action', () => {
      it('should NOT pass isIgnoreDBLock for local operations', async () => {
        const action = {
          type: TaskSharedActions.deleteIssueProviders.type,
          ids: ['provider-1', 'provider-2'],
          meta: { isPersistent: true, isRemote: false },
        } as unknown as PersistentAction;

        await service.handleOperation(action);

        expect(
          mockTaskArchiveService.unlinkIssueProviderFromArchiveTasks,
        ).toHaveBeenCalledWith('provider-1');
        expect(
          mockTaskArchiveService.unlinkIssueProviderFromArchiveTasks,
        ).toHaveBeenCalledWith('provider-2');
      });
    });

    describe('unhandled actions', () => {
      it('should not throw for unknown action types', async () => {
        const action = {
          type: '[Unknown] Random Action',
          meta: { isPersistent: true, isRemote: true },
        } as PersistentAction;

        await expectAsync(service.handleOperation(action)).toBeResolved();
      });
    });

    describe('idempotency', () => {
      it('should be safe to call multiple times for same restoreTask action', async () => {
        const task = createMockTask('task-1');
        const action = {
          type: TaskSharedActions.restoreTask.type,
          task,
          subTasks: [],
          meta: { isPersistent: true, isRemote: true },
        } as unknown as PersistentAction;

        await service.handleOperation(action);
        await service.handleOperation(action);

        expect(mockTaskArchiveService.deleteTasks).toHaveBeenCalledTimes(2);
      });
    });

    describe('error handling', () => {
      it('should propagate errors from deleteTasks', async () => {
        const error = new Error('Delete failed');
        mockTaskArchiveService.deleteTasks.and.returnValue(Promise.reject(error));

        const task = createMockTask('task-1');
        const action = {
          type: TaskSharedActions.restoreTask.type,
          task,
          subTasks: [],
          meta: { isPersistent: true, isRemote: true },
        } as unknown as PersistentAction;

        await expectAsync(service.handleOperation(action)).toBeRejectedWith(error);
      });

      it('should propagate errors from removeAllArchiveTasksForProject', async () => {
        const error = new Error('Remove project tasks failed');
        mockTaskArchiveService.removeAllArchiveTasksForProject.and.returnValue(
          Promise.reject(error),
        );

        const action = {
          type: TaskSharedActions.deleteProject.type,
          projectId: 'project-1',
          noteIds: [],
          allTaskIds: [],
          meta: { isPersistent: true, isRemote: true },
        } as unknown as PersistentAction;

        await expectAsync(service.handleOperation(action)).toBeRejectedWith(error);
      });

      it('should propagate errors from removeTagsFromAllTasks', async () => {
        const error = new Error('Remove tags failed');
        mockTaskArchiveService.removeTagsFromAllTasks.and.returnValue(
          Promise.reject(error),
        );

        const action = {
          type: deleteTag.type,
          id: 'tag-1',
          meta: { isPersistent: true, isRemote: true },
        } as unknown as PersistentAction;

        await expectAsync(service.handleOperation(action)).toBeRejectedWith(error);
      });

      it('should propagate errors from removeRepeatCfgFromArchiveTasks', async () => {
        const error = new Error('Remove repeat cfg failed');
        mockTaskArchiveService.removeRepeatCfgFromArchiveTasks.and.returnValue(
          Promise.reject(error),
        );

        const action = {
          type: TaskSharedActions.deleteTaskRepeatCfg.type,
          taskRepeatCfgId: 'repeat-cfg-1',
          taskIdsToUnlink: [],
          meta: { isPersistent: true, isRemote: true },
        } as unknown as PersistentAction;

        await expectAsync(service.handleOperation(action)).toBeRejectedWith(error);
      });

      it('should propagate errors from unlinkIssueProviderFromArchiveTasks for single provider', async () => {
        const error = new Error('Unlink issue provider failed');
        mockTaskArchiveService.unlinkIssueProviderFromArchiveTasks.and.returnValue(
          Promise.reject(error),
        );

        const action = {
          type: TaskSharedActions.deleteIssueProvider.type,
          issueProviderId: 'provider-1',
          taskIdsToUnlink: [],
          meta: { isPersistent: true, isRemote: true },
        } as unknown as PersistentAction;

        await expectAsync(service.handleOperation(action)).toBeRejectedWith(error);
      });

      it('should propagate errors from unlinkIssueProviderFromArchiveTasks for multiple providers', async () => {
        const error = new Error('Unlink issue providers failed');
        mockTaskArchiveService.unlinkIssueProviderFromArchiveTasks.and.returnValue(
          Promise.reject(error),
        );

        const action = {
          type: TaskSharedActions.deleteIssueProviders.type,
          ids: ['provider-1', 'provider-2'],
          meta: { isPersistent: true, isRemote: true },
        } as unknown as PersistentAction;

        await expectAsync(service.handleOperation(action)).toBeRejectedWith(error);
      });
    });

    describe('local vs remote operation handling', () => {
      describe('restoreTask', () => {
        it('should NOT pass isIgnoreDBLock for local operations', async () => {
          const task = createMockTask('task-1', []);
          const action = {
            type: TaskSharedActions.restoreTask.type,
            task,
            subTasks: [],
            meta: { isPersistent: true, isRemote: false },
          } as unknown as PersistentAction;

          await service.handleOperation(action);

          // For local operations, DB is not locked, so no isIgnoreDBLock needed
          expect(mockTaskArchiveService.deleteTasks).toHaveBeenCalledWith(['task-1']);
        });
      });
    });
  });
});

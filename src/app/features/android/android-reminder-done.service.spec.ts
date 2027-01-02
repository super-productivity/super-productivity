import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, ReplaySubject } from 'rxjs';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { BackgroundExitSyncService } from '../../imex/sync/background-exit-sync.service';
import { SyncBusyService } from '../../imex/sync/sync-busy.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { OperationCaptureService } from '../../op-log/capture/operation-capture.service';
import { OperationLogStoreService } from '../../op-log/persistence/operation-log-store.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { TaskArchiveService } from '../archive/task-archive.service';
import {
  AndroidReminderDoneService,
  REMINDER_DRAIN_BUDGET_MS,
  ReminderDoneResult,
} from './android-reminder-done.service';

describe('AndroidReminderDoneService', () => {
  let service: AndroidReminderDoneService;
  let flush: jasmine.Spy<() => Promise<void>>;
  let persistFailed: boolean;
  let hasOperation: boolean;
  let isBusy$: BehaviorSubject<boolean>;
  let isLoaded$: ReplaySubject<boolean>;
  const completeTask =
    jasmine.createSpy<(taskId: string, id: string) => Promise<ReminderDoneResult>>(
      'completeTask',
    );
  const push =
    jasmine.createSpy<BackgroundExitSyncService['flushAndPush']>('flushAndPush');
  const queue = {
    peekReminderDoneQueue: () => JSON.stringify([{ id: 'tap-1', taskId: 'task-1' }]),
    acknowledgeReminderDone: jasmine.createSpy<(id: string) => boolean>('acknowledge'),
  };

  beforeEach(() => {
    persistFailed = false;
    hasOperation = false;
    isBusy$ = new BehaviorSubject(false);
    isLoaded$ = new ReplaySubject<boolean>(1);
    flush = jasmine.createSpy<() => Promise<void>>('flush').and.callFake(async () => {
      hasOperation = !persistFailed;
    });
    completeTask.calls.reset();
    completeTask.and.resolveTo('completed');
    push.calls.reset();
    push.and.resolveTo(false);
    queue.acknowledgeReminderDone.calls.reset();
    queue.acknowledgeReminderDone.and.returnValue(true);

    TestBed.configureTestingModule({
      providers: [
        {
          provide: SyncWrapperService,
          useValue: {
            syncCfg$: of({ isEnabled: true }),
          },
        },
        { provide: TaskArchiveService, useValue: { hasTask: async () => false } },
        { provide: SyncBusyService, useValue: { isBusy$ } },
        { provide: OperationWriteFlushService, useValue: { flushPendingWrites: flush } },
        {
          provide: OperationCaptureService,
          useValue: {
            hasUnrecoveredPersistFailure: () => persistFailed,
            getPendingCount: () => 0,
          },
        },
        { provide: BackgroundExitSyncService, useValue: { flushAndPush: push } },
        {
          provide: DataInitStateService,
          useValue: { isAllDataLoadedInitially$: isLoaded$ },
        },
        { provide: OperationLogStoreService, useValue: { hasOp: () => hasOperation } },
      ],
    });
    service = TestBed.inject(AndroidReminderDoneService);
  });

  it('reports that storage works only after IndexedDB answers, even during sync', async () => {
    isBusy$.next(true);
    let answer!: (found: boolean) => void;
    const read = new Promise<boolean>((resolve) => (answer = resolve));
    spyOn(TestBed.inject(OperationLogStoreService), 'hasOp').and.returnValue(read);
    const reminderDoneStorageReady = jasmine.createSpy('reminderDoneStorageReady');
    const check = service.checkStorage({ reminderDoneStorageReady }, 'native-request');
    expect(reminderDoneStorageReady).not.toHaveBeenCalled();

    answer(false);
    await check;
    expect(reminderDoneStorageReady).toHaveBeenCalledOnceWith('native-request');
  });

  it('acknowledges the tap after saving the task and before pushing', async () => {
    isLoaded$.next(true);
    await service.drain(queue, completeTask, false);

    expect(completeTask).toHaveBeenCalledOnceWith('task-1', 'tap-1');
    expect(queue.acknowledgeReminderDone).toHaveBeenCalledOnceWith('tap-1');
    expect(completeTask).toHaveBeenCalledBefore(flush);
    expect(flush).toHaveBeenCalledBefore(queue.acknowledgeReminderDone);
    expect(queue.acknowledgeReminderDone).toHaveBeenCalledBefore(push);
  });

  it('keeps a tap in the queue until an active sync lets it save', async () => {
    jasmine.clock().install();
    try {
      const now = spyOn(performance, 'now').and.returnValue(0);
      isLoaded$.next(true);
      isBusy$.next(true);
      const drain = service.drain(
        queue,
        completeTask,
        false,
        performance.now() + REMINDER_DRAIN_BUDGET_MS,
      );
      await Promise.resolve();
      await Promise.resolve();
      jasmine.clock().tick(12_000);
      now.and.returnValue(12_000);
      expect(completeTask).not.toHaveBeenCalled();
      expect(queue.acknowledgeReminderDone).not.toHaveBeenCalled();

      isBusy$.next(false);
      await drain;
      expect(queue.acknowledgeReminderDone).toHaveBeenCalledOnceWith('tap-1');
      expect(push).toHaveBeenCalledOnceWith({
        budgetMs: REMINDER_DRAIN_BUDGET_MS - 12_000,
        checkRemote: false,
      });
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('keeps the tap queued if the write attempt failed', async () => {
    isLoaded$.next(true);
    persistFailed = true;
    await service.drain(queue, completeTask, false);

    expect(flush).toHaveBeenCalled();
    expect(queue.acknowledgeReminderDone).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('waits for task data to load before completing an action', async () => {
    const drain = service.drain(queue, completeTask, false);
    await Promise.resolve();
    expect(completeTask).not.toHaveBeenCalled();
    expect(queue.acknowledgeReminderDone).not.toHaveBeenCalled();

    isLoaded$.next(true);
    await drain;
    expect(queue.acknowledgeReminderDone).toHaveBeenCalledOnceWith('tap-1');
  });

  it('keeps a missing task queued until sync downloads the task', async () => {
    isLoaded$.next(true);
    completeTask.and.resolveTo('missing');
    await service.drain(queue, completeTask, false);
    expect(queue.acknowledgeReminderDone).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledOnceWith({ budgetMs: undefined, checkRemote: true });

    completeTask.and.resolveTo('completed');
    await service.drain(queue, completeTask, true);
    expect(queue.acknowledgeReminderDone).toHaveBeenCalledOnceWith('tap-1');
  });

  it('saves and uploads a task downloaded during the same reminder request', async () => {
    isLoaded$.next(true);
    completeTask.and.returnValues(
      Promise.resolve('missing'),
      Promise.resolve('completed'),
    );
    push.and.resolveTo(true);
    await service.drain(queue, completeTask, false);

    expect(completeTask).toHaveBeenCalledTimes(2);
    expect(queue.acknowledgeReminderDone).toHaveBeenCalledOnceWith('tap-1');
    expect(push).toHaveBeenCalledTimes(2);
  });

  it('does not clear a missing tap after a sync that may predate it', async () => {
    isLoaded$.next(true);
    completeTask.and.resolveTo('missing');
    await service.drain(queue, completeTask, true);

    expect(queue.acknowledgeReminderDone).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('acknowledges a saved tap without completing its task again', async () => {
    isLoaded$.next(true);
    hasOperation = true;
    await service.drain(queue, completeTask, true);

    expect(completeTask).not.toHaveBeenCalled();
    expect(queue.acknowledgeReminderDone).toHaveBeenCalledOnceWith('tap-1');
  });
});

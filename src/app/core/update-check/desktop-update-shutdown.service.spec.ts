import { createEnvironmentInjector, EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { DesktopUpdateShutdownService } from './desktop-update-shutdown.service';
import { DesktopUpdateBridgeService } from './desktop-update-bridge.service';
import { TaskService } from '../../features/tasks/task.service';
import { SimpleCounterService } from '../../features/simple-counter/simple-counter.service';
import { DataInitStateService } from '../data-init/data-init-state.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { OperationCaptureService } from '../../op-log/capture/operation-capture.service';
import {
  clearDeferredActions,
  setIsApplyingRemoteOps,
} from '../../op-log/capture/operation-capture.meta-reducer';

describe('DesktopUpdateShutdownService', () => {
  let scope: EnvironmentInjector;
  let prepare: ((token: string) => void) | undefined;
  let calls: string[];
  let pending: number;
  let failedWrite: boolean;
  let flushCalls: number;
  let fail: jasmine.Spy;
  let commit: jasmine.Spy;
  let counterFlush: () => void;
  let taskFlush: () => void;
  let beforeDrain: (() => Promise<void>) | undefined;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 100; i++) await Promise.resolve();
  };

  beforeEach(() => {
    calls = [];
    pending = 0;
    failedWrite = false;
    flushCalls = 0;
    beforeDrain = undefined;
    counterFlush = () => {
      calls.push('counter');
    };
    taskFlush = () => {
      calls.push('task-flush');
    };
    fail = jasmine.createSpy('fail');
    commit = jasmine.createSpy('commit').and.callFake(() => {
      calls.push('commit');
    });
    const bridge = {
      isAvailable: () => true,
      onDesktopUpdatePrepare: (listener: (token: string) => void) => {
        prepare = listener;
        return () => {
          prepare = undefined;
        };
      },
      commitDesktopUpdateShutdown: commit,
      failDesktopUpdatePreparation: fail,
    };
    TestBed.configureTestingModule({
      providers: [
        DesktopUpdateShutdownService,
        { provide: DesktopUpdateBridgeService, useValue: bridge },
        {
          provide: TaskService,
          useValue: {
            pauseCurrent: () => calls.push('pause'),
            flushAccumulatedTimeSpent: () => taskFlush(),
          },
        },
        {
          provide: SimpleCounterService,
          useValue: { flushAccumulatedTime: () => counterFlush() },
        },
        {
          provide: DataInitStateService,
          useValue: { isAllDataLoadedInitially$: of(true) },
        },
        {
          provide: OperationCaptureService,
          useValue: {
            getPendingCount: () => pending,
            hasUnrecoveredPersistFailure: () => failedWrite,
          },
        },
        {
          provide: OperationWriteFlushService,
          useValue: {
            flushThenRunExclusive: async <T>(callback: () => Promise<T>): Promise<T> => {
              calls.push('write-lock');
              flushCalls++;
              await beforeDrain?.();
              pending = 0;
              return callback();
            },
          },
        },
      ],
    });
    scope = createEnvironmentInjector(
      [DesktopUpdateShutdownService],
      TestBed.inject(EnvironmentInjector),
    );
    scope.get(DesktopUpdateShutdownService).init();
  });

  afterEach(() => {
    if (!scope.destroyed) scope.destroy();
    TestBed.resetTestingModule();
    clearDeferredActions();
    setIsApplyingRemoteOps(false);
  });

  it('pauses and flushes time before committing synchronously inside the drained lock', async () => {
    prepare!('attempt');
    await settle();
    expect(calls).toEqual([
      'pause',
      'task-flush',
      'counter',
      'write-lock',
      'pause',
      'task-flush',
      'counter',
      'commit',
    ]);
    expect(commit).toHaveBeenCalledOnceWith('attempt');
    // A successful bridge destroys the document instead of returning. The
    // in-process stub does return, which must be treated as a rejected cutoff.
    expect(fail).toHaveBeenCalledOnceWith('attempt');
  });

  it('rejects a canceled continuation without blocking or clearing a newer preparation', async () => {
    const releases: Array<() => void> = [];
    beforeDrain = () => new Promise<void>((resolve) => releases.push(resolve));
    prepare!('old-attempt');
    await settle();
    scope.get(DesktopUpdateShutdownService).cancelPreparation();
    prepare!('new-attempt');
    await settle();
    expect(releases.length).toBe(2);
    releases[0]();
    await settle();
    expect(commit).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
    releases[1]();
    await settle();
    expect(commit).toHaveBeenCalledOnceWith('new-attempt');
    expect(fail).toHaveBeenCalledOnceWith('new-attempt');
  });

  it('never treats a drained counter as proof of durability after a failed write', async () => {
    failedWrite = true;
    prepare!('failed-write');
    await settle();
    expect(commit).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledOnceWith('failed-write');
  });

  it('does not destroy the renderer during remote application', async () => {
    setIsApplyingRemoteOps(true);
    prepare!('remote-window');
    await settle();
    expect(commit).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledOnceWith('remote-window');
  });

  it('releases the lock and drains again when the final counter flush captures another operation', async () => {
    let count = 0;
    counterFlush = () => {
      if (++count === 2) pending = 1;
    };
    prepare!('late-counter-tick');
    await settle();
    expect(flushCalls).toBe(2);
    expect(commit).toHaveBeenCalledOnceWith('late-counter-tick');
  });

  it('drains again when task tracking restarted during preparation captures another write', async () => {
    let count = 0;
    taskFlush = () => {
      if (++count === 2) pending = 1;
    };
    prepare!('late-task-tick');
    await settle();
    expect(flushCalls).toBe(2);
    expect(commit).toHaveBeenCalledOnceWith('late-task-tick');
  });

  it('bounds a busy cutoff and leaves the document available without invoking an installer', async () => {
    counterFlush = () => {
      pending = 1;
    };
    prepare!('busy');
    await settle();
    expect(flushCalls).toBe(10);
    expect(commit).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledOnceWith('busy');
  });

  it('cleans up the main-process preparation subscription on document destruction', () => {
    scope.destroy();
    expect(prepare).toBeUndefined();
  });
});

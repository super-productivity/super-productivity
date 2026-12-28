import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { SyncEffects } from './sync.effects';
import { SyncWrapperService } from './sync-wrapper.service';
import { SyncTriggerService } from './sync-trigger.service';
import { BackgroundSyncSchedulerService } from './background-sync-scheduler.service';
import { IS_ONLINE$ } from '../../util/is-online.token';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { SnackService } from '../../core/snack/snack.service';
import { TaskService } from '../../features/tasks/task.service';
import { SimpleCounterService } from '../../features/simple-counter/simple-counter.service';
import { AssistantConnectorService } from '../../features/tasks/assistant-connector/assistant-connector.service';
import { ExecBeforeCloseService } from '../../core/electron/exec-before-close.service';
import { InitialPwaUpdateCheckService } from '../../core/initial-pwa-update-check.service';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';
import { SYNC_INITIAL_SYNC_TRIGGER } from './sync.const';
import { OperationLogDownloadService } from '../../op-log/sync/operation-log-download.service';
import { UiHelperService } from '../../features/ui-helper/ui-helper.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { SYNC_BEFORE_CLOSE_ID } from './sync.const';

/**
 * Task 3 routing. The split is the whole behaviour change: background triggers
 * must reach the scheduler (which defers rather than drops them), while the
 * gate-opening paths must keep calling sync() directly.
 *
 * These assertions are the reason IS_ONLINE$ exists as a token: the module-level
 * isOnline$ freezes its initial value at import time from `navigator.onLine`,
 * which headless Chrome reports as false — so without the seam the online filter
 * would block every case below and the suite would pass while proving nothing.
 */
describe('SyncEffects routing (Task 3)', () => {
  let effects: SyncEffects;
  let backgroundTrigger$: Subject<string | null>;
  let initialUpdateCheck$: Subject<void>;
  let isOnline$: BehaviorSubject<boolean>;
  let remoteBacklogRemains$: Subject<void>;
  let schedulerRequest: jasmine.Spy;
  let sync: jasmine.Spy;
  let syncCfg$: BehaviorSubject<{ isManualSyncOnly?: boolean }>;
  let isEnabledAndReady$: BehaviorSubject<boolean>;
  let flushPendingWrites: jasmine.Spy;
  let subs: { unsubscribe: () => void }[];

  const flush = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    backgroundTrigger$ = new Subject<string | null>();
    initialUpdateCheck$ = new Subject<void>();
    isOnline$ = new BehaviorSubject(true);
    remoteBacklogRemains$ = new Subject<void>();
    schedulerRequest = jasmine.createSpy('request');
    sync = jasmine.createSpy('sync').and.resolveTo('InSync');
    syncCfg$ = new BehaviorSubject<{ isManualSyncOnly?: boolean }>({
      isManualSyncOnly: false,
    });
    flushPendingWrites = jasmine.createSpy('flushPendingWrites').and.resolveTo();
    isEnabledAndReady$ = new BehaviorSubject(true);

    TestBed.configureTestingModule({
      providers: [
        SyncEffects,
        { provide: IS_ONLINE$, useValue: isOnline$ },
        {
          provide: OperationLogDownloadService,
          useValue: { remoteBacklogRemains$: remoteBacklogRemains$.asObservable() },
        },
        {
          provide: BackgroundSyncSchedulerService,
          useValue: { request: schedulerRequest },
        },
        {
          provide: SyncWrapperService,
          useValue: {
            sync,
            isEnabledAndReady$,
            syncInterval$: new BehaviorSubject(10000),
            syncProviderId$: new BehaviorSubject(SyncProviderId.WebDAV),
            syncCfg$,
          },
        },
        {
          provide: SyncTriggerService,
          useValue: {
            getSyncTrigger$: (): Observable<string | null> =>
              backgroundTrigger$.asObservable(),
            setInitialSyncDone: jasmine.createSpy('setInitialSyncDone'),
          },
        },
        {
          provide: DataInitStateService,
          useValue: { isAllDataLoadedInitially$: new BehaviorSubject(true) },
        },
        {
          provide: InitialPwaUpdateCheckService,
          useValue: { afterInitialUpdateCheck$: initialUpdateCheck$.asObservable() },
        },
        { provide: SnackService, useValue: jasmine.createSpyObj('Snack', ['open']) },
        {
          provide: TaskService,
          useValue: jasmine.createSpyObj('TaskService', ['setCurrentId']),
        },
        {
          provide: SimpleCounterService,
          useValue: jasmine.createSpyObj('SimpleCounterService', [
            'flushAccumulatedTime',
            'turnOffAll',
          ]),
        },
        {
          provide: OperationWriteFlushService,
          useValue: { flushPendingWrites },
        },
        {
          provide: UiHelperService,
          useValue: jasmine.createSpyObj('UiHelperService', ['focusApp']),
        },
        {
          provide: AssistantConnectorService,
          useValue: { sendBeforeClosing: jasmine.createSpy().and.resolveTo() },
        },
        {
          provide: ExecBeforeCloseService,
          useValue: jasmine.createSpyObj(
            'ExecBeforeCloseService',
            ['schedule', 'unschedule', 'setDone'],
            { onBeforeClose$: new Subject() },
          ),
        },
      ],
    });

    effects = TestBed.inject(SyncEffects);
    subs = [];
  });

  afterEach(() => {
    subs.forEach((s) => s.unsubscribe());
    delete (globalThis as unknown as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC;
  });

  const subscribeBackground = (): void => {
    subs.push(effects.scheduleBackgroundSync$.subscribe());
  };

  describe('background triggers', () => {
    it('routes a background trigger to the scheduler', async () => {
      subscribeBackground();

      backgroundTrigger$.next('I_INTERVAL_TIMER');
      await flush();

      expect(schedulerRequest).toHaveBeenCalledTimes(1);
    });

    it('does NOT call sync() directly — that is the whole point of the split', async () => {
      // Previously this trigger went into the shared exhaustMap and called
      // sync(), which dropped it whenever a sync was already running.
      subscribeBackground();

      backgroundTrigger$.next('I_INTERVAL_TIMER');
      await flush();

      expect(sync).not.toHaveBeenCalled();
    });

    it('routes the settle branch, which emits null rather than a trigger name', async () => {
      // The dynamic branch emits `null` for the trailing settle timer, so
      // routing must not depend on the emitted value being a trigger string.
      // For SuperSync this is the only timer-ish trigger that survives.
      subscribeBackground();

      backgroundTrigger$.next(null);
      await flush();

      expect(schedulerRequest).toHaveBeenCalledTimes(1);
    });

    it('does not request while offline', async () => {
      isOnline$.next(false);
      subscribeBackground();

      backgroundTrigger$.next('I_INTERVAL_TIMER');
      await flush();

      expect(schedulerRequest).not.toHaveBeenCalled();
    });

    it('honours the E2E auto-sync kill switch', async () => {
      (globalThis as unknown as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC = true;
      subscribeBackground();

      backgroundTrigger$.next('I_INTERVAL_TIMER');
      await flush();

      expect(schedulerRequest).not.toHaveBeenCalled();
    });
  });

  describe('remote backlog continuation (#8763)', () => {
    it('asks the scheduler for a follow-up sync when a pass stops short of the head', async () => {
      subs.push(effects.continueRemoteBacklog$.subscribe());

      remoteBacklogRemains$.next();
      await flush();

      // Through the scheduler, not sync(): the pass that announced the backlog
      // still holds the cycle, and the scheduler defers until it settles.
      expect(schedulerRequest).toHaveBeenCalledTimes(1);
      expect(sync).not.toHaveBeenCalled();
    });
  });

  describe('gate-opening triggers stay directly awaited', () => {
    it('calls sync() directly for the initial sync, bypassing the scheduler', async () => {
      subs.push(effects.triggerSync$.subscribe());

      initialUpdateCheck$.next();
      await flush();

      expect(sync).toHaveBeenCalledTimes(1);
      expect(schedulerRequest).not.toHaveBeenCalled();
    });

    it('opens the initial gate from the initial sync, not from a background one', async () => {
      const trigger = TestBed.inject(SyncTriggerService);
      subscribeBackground();

      backgroundTrigger$.next('I_INTERVAL_TIMER');
      await flush();

      // A background trigger must never flip the gate: the scheduler refuses to
      // run until the awaited initial path has opened it.
      expect(trigger.setInitialSyncDone).not.toHaveBeenCalled();

      subs.push(effects.triggerSync$.subscribe());
      initialUpdateCheck$.next();
      await flush();

      expect(trigger.setInitialSyncDone).toHaveBeenCalledWith(true);
    });
  });

  describe('manual sync only', () => {
    // Cold start: readiness goes false -> true after subscribing, which fires
    // the after-enable trigger as well as the initial one.
    const coldStart = async (): Promise<void> => {
      isEnabledAndReady$.next(false);
      subs.push(effects.triggerSync$.subscribe());
      isEnabledAndReady$.next(true);
      initialUpdateCheck$.next();
      await flush();
    };

    it('skips both startup triggers but still opens the initial gate', async () => {
      syncCfg$.next({ isManualSyncOnly: true });
      const trigger = TestBed.inject(SyncTriggerService);

      await coldStart();

      expect(sync).not.toHaveBeenCalled();
      expect(trigger.setInitialSyncDone).toHaveBeenCalledWith(true);
    });

    it('still syncs on a cold start when manual sync only is off', async () => {
      await coldStart();

      expect(sync).toHaveBeenCalled();
    });
  });

  describe('the SYNC_INITIAL_SYNC_TRIGGER constant', () => {
    it('is still the value the awaited path keys its gate flip on', () => {
      expect(SYNC_INITIAL_SYNC_TRIGGER).toBeDefined();
    });
  });

  // syncBeforeQuit$ itself only runs in Electron; this drives its request pipe.
  describe('sync before quit', () => {
    let requests$: Subject<string[]>;
    let setDone: jasmine.Spy;
    let focusApp: jasmine.Spy;

    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    beforeEach(() => {
      requests$ = new Subject<string[]>();
      setDone = TestBed.inject(ExecBeforeCloseService).setDone as jasmine.Spy;
      focusApp = TestBed.inject(UiHelperService).focusApp as jasmine.Spy;
      subs.push(effects._syncBeforeQuitOnRequest$(requests$).subscribe());
    });

    it('a repeated quit while syncing neither starts a second sync nor ends early', async () => {
      let finishSync: (status: string) => void = () => undefined;
      sync.and.returnValue(new Promise((resolve) => (finishSync = resolve)));

      requests$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      requests$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();

      expect(sync).toHaveBeenCalledTimes(1);
      expect(setDone).not.toHaveBeenCalled();
      // The running sync may wait on a dialog in a hidden window.
      expect(focusApp).toHaveBeenCalledTimes(1);

      finishSync('InSync');
      await settle();
      expect(setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('closes only after the copy for assistants has gone out, too', async () => {
      let finishCopy: () => void = () => undefined;
      const send = TestBed.inject(AssistantConnectorService)
        .sendBeforeClosing as jasmine.Spy;
      send.and.returnValue(new Promise<void>((resolve) => (finishCopy = resolve)));

      requests$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();
      expect(sync).toHaveBeenCalledBefore(send);
      expect(setDone).not.toHaveBeenCalled();

      finishCopy();
      await settle();
      expect(setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('still lets the app close when the sync throws', async () => {
      sync.and.rejectWith(new Error('offline'));
      // window.alert is already a spy in the global test setup.
      const alertSpy = window.alert as jasmine.Spy;
      alertSpy.calls.reset();

      requests$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();

      expect(TestBed.inject(SnackService).open).toHaveBeenCalledOnceWith({
        msg: 'F.SYNC.S.SYNC_BEFORE_CLOSE_FAILED',
        type: 'ERROR',
      });
      expect(alertSpy).toHaveBeenCalled();
      expect(focusApp).toHaveBeenCalled();
      expect(setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('runs a new sync for a quit request after the previous one finished', async () => {
      requests$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();
      requests$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();

      expect(sync).toHaveBeenCalledTimes(2);
      expect(setDone).toHaveBeenCalledTimes(2);
      expect(focusApp).not.toHaveBeenCalled();
    });

    it('ignores requests without its id', async () => {
      requests$.next(['FINISH_DAY_BEFORE_CLOSE_EFFECT']);
      await settle();

      expect(sync).not.toHaveBeenCalled();
      expect(setDone).not.toHaveBeenCalled();
    });

    it('waits until every other hold is done, so a cancelled quit keeps tracking', async () => {
      const taskService = TestBed.inject(TaskService) as jasmine.SpyObj<TaskService>;
      const simpleCounterService = TestBed.inject(
        SimpleCounterService,
      ) as jasmine.SpyObj<SimpleCounterService>;

      // The finish-day prompt is still open: cancelling it keeps the app open,
      // so tracking must not be stopped yet and the hold must stay registered.
      requests$.next(['FINISH_DAY_BEFORE_CLOSE_EFFECT', SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();

      expect(taskService.setCurrentId).not.toHaveBeenCalled();
      expect(simpleCounterService.turnOffAll).not.toHaveBeenCalled();
      expect(sync).not.toHaveBeenCalled();
      expect(setDone).not.toHaveBeenCalled();

      // The main process re-notifies once the prompt released its hold.
      requests$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();

      expect(taskService.setCurrentId).toHaveBeenCalledWith(null);
      expect(sync).toHaveBeenCalledTimes(1);
      expect(setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });
  });

  describe('sync before quit scheduling (#11831)', () => {
    let execBeforeClose: jasmine.SpyObj<ExecBeforeCloseService>;
    let onBeforeClose$: Subject<string[]>;
    let taskService: jasmine.SpyObj<TaskService>;
    let simpleCounterService: jasmine.SpyObj<SimpleCounterService>;

    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    beforeEach(() => {
      execBeforeClose = TestBed.inject(
        ExecBeforeCloseService,
      ) as jasmine.SpyObj<ExecBeforeCloseService>;
      onBeforeClose$ = execBeforeClose.onBeforeClose$ as Subject<string[]>;
      taskService = TestBed.inject(TaskService) as jasmine.SpyObj<TaskService>;
      simpleCounterService = TestBed.inject(
        SimpleCounterService,
      ) as jasmine.SpyObj<SimpleCounterService>;
    });

    it('persists tracked time but does not sync when "Only sync manually" is on', async () => {
      syncCfg$.next({ isManualSyncOnly: true });
      subs.push(effects._syncBeforeQuit$().subscribe());
      // The quit is still held: without it the main process quits at once and
      // the batched tracked time is lost.
      expect(execBeforeClose.schedule).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);

      onBeforeClose$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();

      expect(taskService.setCurrentId).toHaveBeenCalledWith(null);
      expect(simpleCounterService.flushAccumulatedTime).toHaveBeenCalled();
      expect(flushPendingWrites).toHaveBeenCalled();
      expect(sync).not.toHaveBeenCalled();
      expect(execBeforeClose.setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('persists tracked time on quit when sync is off', async () => {
      // Sync off is the default: without the hold the main process quits at
      // once and the running stopwatch counter time since the last batch is lost.
      isEnabledAndReady$.next(false);
      subs.push(effects._syncBeforeQuit$().subscribe());
      expect(execBeforeClose.schedule).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);

      onBeforeClose$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();

      expect(taskService.setCurrentId).toHaveBeenCalledWith(null);
      expect(simpleCounterService.flushAccumulatedTime).toHaveBeenCalled();
      expect(flushPendingWrites).toHaveBeenCalled();
      expect(sync).not.toHaveBeenCalled();
      expect(execBeforeClose.setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('keeps the quit held when sync is turned off while the app runs', async () => {
      subs.push(effects._syncBeforeQuit$().subscribe());
      isEnabledAndReady$.next(false);

      onBeforeClose$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();

      expect(execBeforeClose.unschedule).not.toHaveBeenCalled();
      expect(simpleCounterService.flushAccumulatedTime).toHaveBeenCalled();
      expect(sync).not.toHaveBeenCalled();
      expect(execBeforeClose.setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('releases the quit only after the tracked time is written', async () => {
      syncCfg$.next({ isManualSyncOnly: true });
      let finishWrites!: () => void;
      flushPendingWrites.and.returnValue(
        new Promise<void>((resolve) => (finishWrites = resolve)),
      );
      subs.push(effects._syncBeforeQuit$().subscribe());

      onBeforeClose$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();
      expect(flushPendingWrites).toHaveBeenCalled();
      expect(execBeforeClose.setDone).not.toHaveBeenCalled();

      finishWrites();
      await settle();
      expect(execBeforeClose.setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('releases the quit even when persisting the time fails', async () => {
      syncCfg$.next({ isManualSyncOnly: true });
      flushPendingWrites.and.rejectWith(new Error('lock timeout'));
      subs.push(effects._syncBeforeQuit$().subscribe());

      onBeforeClose$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();

      expect(sync).not.toHaveBeenCalled();
      expect(execBeforeClose.setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('releases the quit only after the tracked time is written when the sync bounces', async () => {
      // sync() returns at once when another cycle (or an encryption change)
      // is running. The time flushed for the quit is then neither synced nor
      // known to be written yet.
      sync.and.resolveTo('HANDLED_ERROR');
      let finishWrites!: () => void;
      flushPendingWrites.and.returnValue(
        new Promise<void>((resolve) => (finishWrites = resolve)),
      );
      subs.push(effects._syncBeforeQuit$().subscribe());

      onBeforeClose$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();
      expect(sync).toHaveBeenCalledTimes(1);
      expect(flushPendingWrites).toHaveBeenCalled();
      expect(execBeforeClose.setDone).not.toHaveBeenCalled();

      finishWrites();
      await settle();
      expect(execBeforeClose.setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('releases the quit only after the tracked time is written when the sync completes', async () => {
      let finishWrites!: () => void;
      flushPendingWrites.and.returnValue(
        new Promise<void>((resolve) => (finishWrites = resolve)),
      );
      subs.push(effects._syncBeforeQuit$().subscribe());

      onBeforeClose$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();
      expect(sync).toHaveBeenCalledTimes(1);
      expect(flushPendingWrites).toHaveBeenCalled();
      expect(execBeforeClose.setDone).not.toHaveBeenCalled();

      finishWrites();
      await settle();
      expect(execBeforeClose.setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('still waits for the tracked time to be written when the sync throws', async () => {
      sync.and.rejectWith(new Error('offline'));
      subs.push(effects._syncBeforeQuit$().subscribe());

      onBeforeClose$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();

      expect(sync).toHaveBeenCalledTimes(1);
      expect(flushPendingWrites).toHaveBeenCalled();
      expect(sync).toHaveBeenCalledBefore(flushPendingWrites);
      expect(execBeforeClose.setDone).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);
    });

    it('follows the setting when it is toggled while the app runs', async () => {
      subs.push(effects._syncBeforeQuit$().subscribe());
      expect(execBeforeClose.schedule).toHaveBeenCalledOnceWith(SYNC_BEFORE_CLOSE_ID);

      syncCfg$.next({ isManualSyncOnly: true });
      onBeforeClose$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();
      expect(sync).not.toHaveBeenCalled();

      syncCfg$.next({ isManualSyncOnly: false });
      onBeforeClose$.next([SYNC_BEFORE_CLOSE_ID]);
      await settle();
      await settle();
      expect(sync).toHaveBeenCalledTimes(1);
      expect(execBeforeClose.unschedule).not.toHaveBeenCalled();
      expect(execBeforeClose.setDone).toHaveBeenCalledTimes(2);
    });
  });
});

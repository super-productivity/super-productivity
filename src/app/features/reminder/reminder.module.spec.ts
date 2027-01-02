import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { NEVER, Observable, of, ReplaySubject, Subject } from 'rxjs';
import { ReminderModule } from './reminder.module';
import { ReminderService } from './reminder.service';
import { SnackService } from '../../core/snack/snack.service';
import { UiHelperService } from '../ui-helper/ui-helper.service';
import { NotifyService } from '../../core/notify/notify.service';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { TaskService } from '../tasks/task.service';
import { SyncTriggerService } from '../../imex/sync/sync-trigger.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { GlobalConfigService } from '../config/global-config.service';
import { CapacitorReminderService } from '../../core/platform/capacitor-reminder.service';
import {
  NOTIFICATION_ACTION,
  NotificationActionEvent,
} from '../../core/platform/capacitor-notification.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { T } from 'src/app/t.const';
import { Task, TaskWithReminderData } from '../tasks/task.model';
import { DialogViewTaskRemindersComponent } from '../tasks/dialog-view-task-reminders/dialog-view-task-reminders.component';
import { DateService } from '../../core/date/date.service';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { getRepeatableTaskId } from '../task-repeat-cfg/get-repeatable-task-id.util';
import { TaskRepeatCfgService } from '../task-repeat-cfg/task-repeat-cfg.service';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../task-repeat-cfg/task-repeat-cfg.model';
import { closeAudioContext } from '../../util/audio-context';
import { startLoopingAlarm, stopLoopingAlarm } from '../../util/looping-alarm';

describe('ReminderModule dialog opening', () => {
  let matDialogSpy: jasmine.SpyObj<MatDialog>;
  let uiHelperSpy: jasmine.SpyObj<UiHelperService>;
  let remindersActive$: Subject<TaskWithReminderData[]>;
  let syncDone$: Subject<void>;
  let isFocusWindow: boolean;
  let useAlarmStyleReminders: boolean;

  const reminder = {
    id: 'task-1',
    title: 'Task 1',
    reminderData: { remindAt: Date.now() - 1000 },
  } as TaskWithReminderData;

  beforeEach(() => {
    remindersActive$ = new Subject<TaskWithReminderData[]>();
    syncDone$ = new Subject<void>();
    matDialogSpy = jasmine.createSpyObj('MatDialog', ['open'], { openDialogs: [] });
    uiHelperSpy = jasmine.createSpyObj('UiHelperService', [
      'focusApp',
      'focusAppAfterNotification',
    ]);
    isFocusWindow = false;
    useAlarmStyleReminders = false;

    const taskServiceSpy = jasmine.createSpyObj('TaskService', ['currentTaskId']);
    taskServiceSpy.currentTaskId.and.returnValue(null);

    const notifyServiceSpy = jasmine.createSpyObj('NotifyService', ['notify']);
    notifyServiceSpy.notify.and.resolveTo();

    TestBed.configureTestingModule({
      providers: [
        ReminderModule,
        {
          provide: ReminderService,
          useValue: jasmine.createSpyObj(
            'ReminderService',
            ['init', 'isReminderUiSuppressed', 'suppressReminderUiAfterDismiss'],
            { onRemindersActive$: remindersActive$ },
          ),
        },
        { provide: MatDialog, useValue: matDialogSpy },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
        { provide: UiHelperService, useValue: uiHelperSpy },
        { provide: IS_ELECTRON_TOKEN, useValue: true },
        { provide: NotifyService, useValue: notifyServiceSpy },
        {
          provide: LayoutService,
          useValue: jasmine.createSpyObj('LayoutService', ['isShowAddTaskBar']),
        },
        { provide: TaskService, useValue: taskServiceSpy },
        {
          provide: TaskRepeatCfgService,
          useValue: jasmine.createSpyObj('TaskRepeatCfgService', [
            'getTaskRepeatCfgByIdAllowUndefined$',
            'addCopyOfPastOccurrence',
          ]),
        },
        {
          provide: SyncTriggerService,
          useValue: {
            // SuperSync opens the lenient gate right after load; the dialog must
            // wait for the strict one so it doesn't show reminders done elsewhere
            afterInitialSyncDoneAndDataLoadedInitially$: of(true),
            afterInitialSyncDoneStrict$: syncDone$,
          },
        },
        {
          provide: SyncWrapperService,
          useValue: jasmine.createSpyObj('SyncWrapperService', ['sync']),
        },
        { provide: Store, useValue: jasmine.createSpyObj('Store', ['dispatch']) },
        {
          provide: GlobalConfigService,
          useValue: {
            cfg: () => ({ reminder: { isFocusWindow, useAlarmStyleReminders } }),
          },
        },
        {
          provide: CapacitorReminderService,
          useValue: jasmine.createSpyObj('CapacitorReminderService', ['initialize'], {
            action$: NEVER,
          }),
        },
      ],
    });
  });

  const triggerReminder = (): void => {
    TestBed.inject(ReminderModule);
    syncDone$.next();
    tick(1000);
    remindersActive$.next([reminder]);
  };

  const mockAudioSources = (): jasmine.SpyObj<AudioBufferSourceNode>[] => {
    const sources: jasmine.SpyObj<AudioBufferSourceNode>[] = [];
    closeAudioContext();
    spyOn(window as any, 'AudioContext').and.returnValue({
      state: 'running',
      destination: {},
      close: jasmine.createSpy('close'),
      createBufferSource: () => {
        const source = jasmine.createSpyObj<AudioBufferSourceNode>('source', [
          'connect',
          'disconnect',
          'start',
          'stop',
        ]);
        sources.push(source);
        return source;
      },
      createGain: () => ({
        gain: {},
        connect: () => undefined,
        disconnect: () => undefined,
      }),
      decodeAudioData: () => Promise.resolve({}),
    });
    spyOn(window, 'fetch').and.resolveTo({
      ok: true,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)),
    } as Response);
    return sources;
  };

  it('focuses the app via the delayed notification path when the setting is on (#10410)', fakeAsync(() => {
    isFocusWindow = true;
    triggerReminder();

    expect(uiHelperSpy.focusAppAfterNotification).toHaveBeenCalledOnceWith({
      isReminder: true,
    });
    expect(uiHelperSpy.focusApp).not.toHaveBeenCalled();
  }));

  it('does not focus the app when the setting is off', fakeAsync(() => {
    triggerReminder();

    expect(uiHelperSpy.focusAppAfterNotification).not.toHaveBeenCalled();
    expect(uiHelperSpy.focusApp).not.toHaveBeenCalled();
  }));

  it('waits for the strict initial sync before opening the dialog', fakeAsync(() => {
    TestBed.inject(ReminderModule);
    tick(5000);
    remindersActive$.next([reminder]);

    expect(matDialogSpy.open).not.toHaveBeenCalled();

    syncDone$.next();
    tick(1000);
    remindersActive$.next([reminder]);

    expect(matDialogSpy.open).toHaveBeenCalledTimes(1);
  }));

  it('opens task reminder dialog as dismissable (no disableClose)', fakeAsync(() => {
    TestBed.inject(ReminderModule);

    syncDone$.next();
    tick(1000);
    remindersActive$.next([reminder]);

    expect(matDialogSpy.open).toHaveBeenCalledOnceWith(DialogViewTaskRemindersComponent, {
      restoreFocus: true,
      data: {
        reminders: [reminder],
      },
    });
  }));

  it('loops the alarm and focuses the app until the dialog closes when alarm-style is on', fakeAsync(() => {
    useAlarmStyleReminders = true;
    const afterClosed$ = new Subject<void>();
    matDialogSpy.open.and.returnValue({ afterClosed: () => afterClosed$ } as never);
    const sources = mockAudioSources();

    triggerReminder();
    flushMicrotasks();

    expect(uiHelperSpy.focusAppAfterNotification).toHaveBeenCalledOnceWith({
      isReminder: true,
    });
    expect(sources[0].loop).toBe(true);
    expect(sources[0].start).toHaveBeenCalled();

    afterClosed$.next();
    flushMicrotasks();

    expect(sources[0].stop).toHaveBeenCalled();
    closeAudioContext();
  }));

  it('keeps a newer alarm loop running when the dialog closes', fakeAsync(() => {
    useAlarmStyleReminders = true;
    const afterClosed$ = new Subject<void>();
    matDialogSpy.open.and.returnValue({ afterClosed: () => afterClosed$ } as never);
    const sources = mockAudioSources();

    triggerReminder();
    flushMicrotasks();
    // e.g. the focus-mode break-end alarm replaces the bell
    startLoopingAlarm('positive.mp3', 50);
    flushMicrotasks();

    afterClosed$.next();
    flushMicrotasks();

    expect(sources.length).toBe(2);
    expect(sources[1].stop).not.toHaveBeenCalled();
    stopLoopingAlarm();
    closeAudioContext();
  }));
});

describe('ReminderModule notification actions', () => {
  let module: ReminderModule;
  let storeSpy: jasmine.SpyObj<Store>;
  let taskServiceSpy: jasmine.SpyObj<TaskService>;
  let syncWrapperSpy: jasmine.SpyObj<SyncWrapperService>;
  let snackServiceSpy: jasmine.SpyObj<SnackService>;
  let taskRepeatCfgServiceSpy: jasmine.SpyObj<TaskRepeatCfgService>;

  // Fixed logical today so predicted repeatable ids in the #10077 tests are
  // deterministic.
  const TODAY_STR = '2026-09-20'; // a Sunday
  const YESTERDAY_STR = '2026-09-19';

  // Its newest due occurrence is yesterday, so lazy creation still adds
  // yesterday's copy when the app is first opened today (#12185).
  const WEEKLY_ON_YESTERDAY_CFG: TaskRepeatCfg = {
    ...DEFAULT_TASK_REPEAT_CFG,
    id: 'cfg-1',
    repeatCycle: 'WEEKLY',
    repeatEvery: 1,
    monday: false,
    tuesday: false,
    wednesday: false,
    thursday: false,
    friday: false,
    saturday: true,
    startDate: '2026-09-05',
    lastTaskCreationDay: '2026-09-12',
    lastTaskCreation: new Date(2026, 8, 12, 12).getTime(),
  };
  // Its newest due occurrence is today, so yesterday's copy is never created.
  const DAILY_CFG: TaskRepeatCfg = {
    ...DEFAULT_TASK_REPEAT_CFG,
    id: 'cfg-1',
    repeatCycle: 'DAILY',
    repeatEvery: 1,
    startDate: '2026-09-05',
    lastTaskCreationDay: '2026-09-18',
    lastTaskCreation: new Date(2026, 8, 18, 12).getTime(),
  };

  // setDeadline enforces mutual exclusivity, so a real task only carries one
  // of deadlineDay / deadlineWithTime. The fixture mirrors the deadlineWithTime
  // case; the deadlineDay-only variant is asserted in its own test below.
  const task = {
    id: 'task-1',
    title: 'Task 1',
    isDone: false,
    dueWithTime: 123,
    deadlineWithTime: 456,
  } as Task;

  const taskWithDeadlineDay = {
    id: 'task-1',
    title: 'Task 1',
    isDone: false,
    deadlineDay: '2026-05-04',
  } as Task;

  const handleIOSNotificationAction = (event: NotificationActionEvent): Promise<void> =>
    (
      module as unknown as {
        _handleIOSNotificationAction: (event: NotificationActionEvent) => Promise<void>;
      }
    )._handleIOSNotificationAction(event);

  beforeEach(() => {
    const action$ = new Subject<NotificationActionEvent>();

    storeSpy = jasmine.createSpyObj('Store', ['dispatch']);
    taskServiceSpy = jasmine.createSpyObj('TaskService', [
      'currentTaskId',
      'focusTask',
      'getByIdOnce$',
      'getByIdLive$',
      'setDone',
    ]);
    taskServiceSpy.currentTaskId.and.returnValue(null);
    taskServiceSpy.getByIdOnce$.and.returnValue(of(task));

    syncWrapperSpy = jasmine.createSpyObj('SyncWrapperService', ['sync']);
    syncWrapperSpy.sync.and.resolveTo();

    snackServiceSpy = jasmine.createSpyObj('SnackService', ['open']);

    taskRepeatCfgServiceSpy = jasmine.createSpyObj('TaskRepeatCfgService', [
      'getTaskRepeatCfgByIdAllowUndefined$',
      'addCopyOfPastOccurrence',
    ]);
    taskRepeatCfgServiceSpy.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
      of(WEEKLY_ON_YESTERDAY_CFG),
    );
    taskRepeatCfgServiceSpy.addCopyOfPastOccurrence.and.resolveTo(false);

    TestBed.configureTestingModule({
      providers: [
        ReminderModule,
        {
          provide: ReminderService,
          useValue: jasmine.createSpyObj(
            'ReminderService',
            ['init', 'isReminderUiSuppressed', 'suppressReminderUiAfterDismiss'],
            { onRemindersActive$: NEVER },
          ),
        },
        {
          provide: MatDialog,
          useValue: jasmine.createSpyObj('MatDialog', ['open'], { openDialogs: [] }),
        },
        {
          provide: SnackService,
          useValue: snackServiceSpy,
        },
        {
          provide: UiHelperService,
          useValue: jasmine.createSpyObj('UiHelperService', ['focusApp']),
        },
        {
          provide: NotifyService,
          useValue: jasmine.createSpyObj('NotifyService', ['notify']),
        },
        {
          provide: LayoutService,
          useValue: jasmine.createSpyObj('LayoutService', ['isShowAddTaskBar']),
        },
        { provide: TaskService, useValue: taskServiceSpy },
        { provide: TaskRepeatCfgService, useValue: taskRepeatCfgServiceSpy },
        {
          provide: SyncTriggerService,
          useValue: {
            afterInitialSyncDoneAndDataLoadedInitially$: NEVER,
            afterInitialSyncDoneStrict$: NEVER,
          },
        },
        { provide: SyncWrapperService, useValue: syncWrapperSpy },
        { provide: Store, useValue: storeSpy },
        { provide: GlobalConfigService, useValue: { cfg: () => ({}) } },
        {
          provide: DateService,
          useValue: {
            todayStr: () => TODAY_STR,
            getLogicalTodayDate: () => new Date(2026, 8, 20),
          },
        },
        {
          provide: CapacitorReminderService,
          useValue: jasmine.createSpyObj('CapacitorReminderService', ['initialize'], {
            action$,
          }),
        },
      ],
    });

    module = TestBed.inject(ReminderModule);
  });

  type SetDeadlinePayload = {
    type: string;
    taskId: string;
    deadlineDay?: string;
    deadlineWithTime?: number;
    deadlineRemindAt: number;
  };

  it('snoozes iOS deadline notification actions via setDeadline (with-time)', async () => {
    spyOn(Date, 'now').and.returnValue(1_000);

    await handleIOSNotificationAction({
      actionId: NOTIFICATION_ACTION.SNOOZE_10M,
      notificationId: 1,
      extra: { relatedId: 'task-1', reminderType: 'DEADLINE' },
    });

    expect(storeSpy.dispatch).toHaveBeenCalledTimes(1);
    const dispatched = storeSpy.dispatch.calls.mostRecent()
      .args[0] as unknown as SetDeadlinePayload;
    expect(dispatched.type).toBe(TaskSharedActions.setDeadline.type);
    expect(dispatched.taskId).toBe('task-1');
    expect(dispatched.deadlineWithTime).toBe(456);
    expect(dispatched.deadlineRemindAt).toBe(601_000);
    // Mutual exclusivity in the reducer — never forward deadlineDay alongside.
    expect(dispatched.deadlineDay).toBeUndefined();
  });

  it('snoozes iOS deadline notification actions via setDeadline (day-only)', async () => {
    spyOn(Date, 'now').and.returnValue(1_000);
    taskServiceSpy.getByIdOnce$.and.returnValue(of(taskWithDeadlineDay));

    await handleIOSNotificationAction({
      actionId: NOTIFICATION_ACTION.SNOOZE_10M,
      notificationId: 1,
      extra: { relatedId: 'task-1', reminderType: 'DEADLINE' },
    });

    expect(storeSpy.dispatch).toHaveBeenCalledTimes(1);
    const dispatched = storeSpy.dispatch.calls.mostRecent()
      .args[0] as unknown as SetDeadlinePayload;
    expect(dispatched.type).toBe(TaskSharedActions.setDeadline.type);
    expect(dispatched.taskId).toBe('task-1');
    expect(dispatched.deadlineDay).toBe('2026-05-04');
    expect(dispatched.deadlineRemindAt).toBe(601_000);
    expect(dispatched.deadlineWithTime).toBeUndefined();
  });

  it('keeps regular iOS task snooze behavior unchanged', async () => {
    spyOn(Date, 'now').and.returnValue(1_000);

    await handleIOSNotificationAction({
      actionId: NOTIFICATION_ACTION.SNOOZE_1H,
      notificationId: 1,
      extra: { relatedId: 'task-1', reminderType: 'TASK' },
    });

    expect(storeSpy.dispatch).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        type: TaskSharedActions.reScheduleTaskWithTime.type,
        task,
        remindAt: 3_601_000,
        dueWithTime: 123,
        isMoveToBacklog: false,
        // issue sync must not push the snoozed time as the planned date
        isIndirectDateChange: true,
      }),
    );
  });

  it('clears deadline reminder when tapping an iOS deadline notification', async () => {
    taskServiceSpy.getByIdOnce$.and.returnValue(
      of({ ...task, deadlineRemindAt: Date.now() - 60_000 }),
    );

    await handleIOSNotificationAction({
      actionId: 'tap',
      notificationId: 1,
      extra: { relatedId: 'task-1', reminderType: 'DEADLINE' },
    });

    expect(storeSpy.dispatch).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        type: TaskSharedActions.clearDeadlineReminder.type,
        taskId: 'task-1',
      }),
    );
    expect(taskServiceSpy.focusTask).toHaveBeenCalledOnceWith('task-1');
  });

  type AndroidHandlers = {
    _handleSnoozeAction: (
      taskId: string,
      newRemindAt: number,
      reminderType?: string,
    ) => Promise<void>;
    _handleTapAction: (taskId: string, reminderType?: string) => Promise<void>;
  };

  it('moves only the deadline reminder for an Android deadline snooze', async () => {
    await (module as unknown as AndroidHandlers)._handleSnoozeAction(
      'task-1',
      9_000,
      'DEADLINE',
    );

    expect(storeSpy.dispatch).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        type: TaskSharedActions.setDeadline.type,
        taskId: 'task-1',
        deadlineWithTime: 456,
        deadlineRemindAt: 9_000,
        // A snooze leaves the deadline as is, so no "Deadline set" snack.
        isSkipSnack: true,
        isIndirectDateChange: true,
      }),
    );
  });

  it('ignores a deadline snooze when the deadline was removed meanwhile', async () => {
    // Without a deadline, setDeadline would store an orphan deadlineRemindAt.
    taskServiceSpy.getByIdOnce$.and.returnValue(
      of({ id: 'task-1', title: 'Task 1', isDone: false } as Task),
    );

    await (module as unknown as AndroidHandlers)._handleSnoozeAction(
      'task-1',
      9_000,
      'DEADLINE',
    );

    expect(storeSpy.dispatch).not.toHaveBeenCalled();
  });

  it('keeps rescheduling the task reminder for an untyped Android snooze', async () => {
    await (module as unknown as AndroidHandlers)._handleSnoozeAction('task-1', 9_000);

    expect(storeSpy.dispatch).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        type: TaskSharedActions.reScheduleTaskWithTime.type,
        remindAt: 9_000,
      }),
    );
  });

  it('clears the deadline reminder when tapping an Android deadline notification', async () => {
    taskServiceSpy.getByIdOnce$.and.returnValue(
      of({ ...task, deadlineRemindAt: Date.now() - 60_000 }),
    );

    await (module as unknown as AndroidHandlers)._handleTapAction('task-1', 'DEADLINE');

    expect(storeSpy.dispatch).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        type: TaskSharedActions.clearDeadlineReminder.type,
        taskId: 'task-1',
      }),
    );
  });

  it('dismisses the due reminder when tapping an Android reminder notification', async () => {
    taskServiceSpy.getByIdOnce$.and.returnValue(
      of({ ...task, remindAt: Date.now() - 60_000 }),
    );

    await (module as unknown as AndroidHandlers)._handleTapAction('task-1');

    expect(storeSpy.dispatch).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        type: TaskSharedActions.dismissReminderOnly.type,
        id: 'task-1',
      }),
    );
    expect(taskServiceSpy.focusTask).toHaveBeenCalledOnceWith('task-1');
  });

  // A reminder still ahead was set after the notification fired: rescheduled
  // meanwhile, or the tap is one Android replays when it recreates the app.
  it('keeps a reminder that is still ahead when its notification is tapped', async () => {
    taskServiceSpy.getByIdOnce$.and.returnValue(
      of({ ...task, remindAt: Date.now() + 3_600_000 }),
    );

    await (module as unknown as AndroidHandlers)._handleTapAction('task-1');

    expect(storeSpy.dispatch).not.toHaveBeenCalled();
    expect(taskServiceSpy.focusTask).toHaveBeenCalledOnceWith('task-1');
  });

  it('keeps a deadline reminder that is still ahead when its notification is tapped', async () => {
    taskServiceSpy.getByIdOnce$.and.returnValue(
      of({ ...task, deadlineRemindAt: Date.now() + 3_600_000 }),
    );

    await (module as unknown as AndroidHandlers)._handleTapAction('task-1', 'DEADLINE');

    expect(storeSpy.dispatch).not.toHaveBeenCalled();
    expect(taskServiceSpy.focusTask).toHaveBeenCalledOnceWith('task-1');
  });

  it('does not touch the task reminder when tapping an Android due-day notification', async () => {
    taskServiceSpy.getByIdOnce$.and.returnValue(
      of({ ...task, remindAt: Date.now() - 60_000 }),
    );

    await (module as unknown as AndroidHandlers)._handleTapAction('task-1', 'DUE_DATE');

    expect(storeSpy.dispatch).not.toHaveBeenCalled();
    expect(taskServiceSpy.focusTask).toHaveBeenCalledOnceWith('task-1');
  });

  it('does not dismiss regular reminders when tapping an iOS due-date notification', async () => {
    // A due reminder: without one there would be nothing to dismiss anyway.
    taskServiceSpy.getByIdOnce$.and.returnValue(
      of({ ...task, remindAt: Date.now() - 60_000 }),
    );

    await handleIOSNotificationAction({
      actionId: 'tap',
      notificationId: 1,
      extra: { relatedId: 'task-1', reminderType: 'DUE_DATE' },
    });

    expect(storeSpy.dispatch).not.toHaveBeenCalled();
    expect(taskServiceSpy.focusTask).toHaveBeenCalledOnceWith('task-1');
  });

  // The Done action routes through the shared _handleDoneAction, which is the
  // handler the #8551 hydration gate protects: once the store is loaded the task
  // resolves and gets marked done. A missing task is only "already completed"
  // when it cannot still be created — regular ids never materialize, while
  // today's predicted repeatable instance id is waited for (see #10077 tests).
  it('marks the task done for a Done notification action', async () => {
    await handleIOSNotificationAction({
      actionId: NOTIFICATION_ACTION.DONE,
      notificationId: 1,
      extra: { relatedId: 'task-1', reminderType: 'TASK' },
    });

    expect(taskServiceSpy.setDone).toHaveBeenCalledOnceWith('task-1');
    expect(snackServiceSpy.open).toHaveBeenCalledWith(
      jasmine.objectContaining({ msg: T.NOTIFICATION.TASK_MARKED_DONE }),
    );
  });

  it('does not setDone for a missing regular task and reports already-completed (#8551 guard)', async () => {
    taskServiceSpy.getByIdOnce$.and.returnValue(of(undefined as unknown as Task));

    await handleIOSNotificationAction({
      actionId: NOTIFICATION_ACTION.DONE,
      notificationId: 1,
      extra: { relatedId: 'task-1', reminderType: 'TASK' },
    });

    expect(taskServiceSpy.setDone).not.toHaveBeenCalled();
    expect(taskServiceSpy.getByIdLive$).not.toHaveBeenCalled();
    expect(taskRepeatCfgServiceSpy.addCopyOfPastOccurrence).not.toHaveBeenCalled();
    expect(snackServiceSpy.open).toHaveBeenCalledWith(
      jasmine.objectContaining({ msg: T.NOTIFICATION.TASK_ALREADY_COMPLETED }),
    );
  });

  // #10077: reminders for repeatable tasks are pre-scheduled natively for a
  // predicted instance id before the task entity exists — the instance is only
  // created lazily after the strict initial-sync gate plus a 1s debounce. A
  // Done tap that beats creation must wait for the instance instead of being
  // dropped as "already completed".
  it('marks the pending repeatable instance done once it appears (#10077)', async () => {
    const predictedId = getRepeatableTaskId('cfg-1', TODAY_STR);
    taskServiceSpy.getByIdOnce$.and.returnValue(of(undefined as unknown as Task));
    const live$ = new Subject<Task>();
    taskServiceSpy.getByIdLive$.and.returnValue(live$);

    const donePromise = handleIOSNotificationAction({
      actionId: NOTIFICATION_ACTION.DONE,
      notificationId: 1,
      extra: { relatedId: predictedId, reminderType: 'TASK' },
    });
    await new Promise((resolve) => setTimeout(resolve));

    expect(taskServiceSpy.getByIdLive$).toHaveBeenCalledOnceWith(predictedId);
    expect(taskServiceSpy.setDone).not.toHaveBeenCalled();

    // The lazy instance creation lands in the store (TaskDueEffects) moments later.
    live$.next({ id: predictedId, isDone: false } as Task);
    await donePromise;

    expect(taskServiceSpy.setDone).toHaveBeenCalledOnceWith(predictedId);
    expect(snackServiceSpy.open).toHaveBeenCalledWith(
      jasmine.objectContaining({ msg: T.NOTIFICATION.TASK_MARKED_DONE }),
    );
  });

  // #12185: the app is first opened the day after the reminder fired. Lazy
  // creation still materializes the newest occurrence up to today, which is
  // yesterday's overdue instance (e.g. a weekly task), so its Done must wait too.
  it('marks a pending repeatable instance from a previous day done once it appears (#12185)', async () => {
    const yesterdayId = getRepeatableTaskId('cfg-1', '2026-09-19');
    taskServiceSpy.getByIdOnce$.and.returnValue(of(undefined as unknown as Task));
    const live$ = new Subject<Task>();
    taskServiceSpy.getByIdLive$.and.returnValue(live$);

    const donePromise = handleIOSNotificationAction({
      actionId: NOTIFICATION_ACTION.DONE,
      notificationId: 1,
      extra: { relatedId: yesterdayId, reminderType: 'TASK' },
    });
    await new Promise((resolve) => setTimeout(resolve));

    expect(taskServiceSpy.getByIdLive$).toHaveBeenCalledOnceWith(yesterdayId);
    live$.next({ id: yesterdayId, isDone: false } as Task);
    await donePromise;

    expect(taskServiceSpy.setDone).toHaveBeenCalledOnceWith(yesterdayId);
    expect(snackServiceSpy.open).toHaveBeenCalledWith(
      jasmine.objectContaining({ msg: T.NOTIFICATION.TASK_MARKED_DONE }),
    );
  });

  it('does not wait for a predicted instance id from a future day (#10077)', async () => {
    const futureId = getRepeatableTaskId('cfg-1', '2026-09-21');
    taskServiceSpy.getByIdOnce$.and.returnValue(of(undefined as unknown as Task));

    await handleIOSNotificationAction({
      actionId: NOTIFICATION_ACTION.DONE,
      notificationId: 1,
      extra: { relatedId: futureId, reminderType: 'TASK' },
    });

    // Lazy creation never materializes an occurrence after today.
    expect(taskServiceSpy.getByIdLive$).not.toHaveBeenCalled();
    expect(taskRepeatCfgServiceSpy.addCopyOfPastOccurrence).not.toHaveBeenCalled();
    expect(taskServiceSpy.setDone).not.toHaveBeenCalled();
    expect(snackServiceSpy.open).toHaveBeenCalledWith(
      jasmine.objectContaining({ msg: T.NOTIFICATION.TASK_ALREADY_COMPLETED }),
    );
  });

  // A previous day's instance is never created once a newer occurrence is due
  // (daily or skip-overdue configs, #12185), so that wait must end too.
  [
    { day: TODAY_STR, label: 'today (#10077)' },
    { day: '2026-09-19', label: 'a previous day (#12185)' },
  ].forEach(({ day, label }) => {
    it(`gives up after the bounded wait when the instance for ${label} is never created`, fakeAsync(() => {
      // 15s ceiling mirrors REPEATABLE_DONE_MAX_WAIT_MS in reminder.module.ts.
      const REPEATABLE_DONE_MAX_WAIT_MS = 15_000;
      const predictedId = getRepeatableTaskId('cfg-1', day);
      taskServiceSpy.getByIdOnce$.and.returnValue(of(undefined as unknown as Task));
      taskServiceSpy.getByIdLive$.and.returnValue(NEVER);

      let settled = false;
      void handleIOSNotificationAction({
        actionId: NOTIFICATION_ACTION.DONE,
        notificationId: 1,
        extra: { relatedId: predictedId, reminderType: 'TASK' },
      }).then(() => (settled = true));

      // Setup microtasks (sync + one-shot read) drain, the wait is armed.
      tick(0);
      expect(taskServiceSpy.getByIdLive$).toHaveBeenCalledOnceWith(predictedId);
      expect(settled).toBe(false);
      expect(taskServiceSpy.setDone).not.toHaveBeenCalled();

      tick(REPEATABLE_DONE_MAX_WAIT_MS + 1);

      expect(settled).toBe(true);
      // #12243: adding the copy is tried last; it refuses here (e.g. a deleted
      // or paused series), so the Done stays dropped.
      expect(taskRepeatCfgServiceSpy.addCopyOfPastOccurrence).toHaveBeenCalledOnceWith(
        'cfg-1',
        day,
      );
      expect(taskServiceSpy.setDone).not.toHaveBeenCalled();
      expect(snackServiceSpy.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.NOTIFICATION.TASK_ALREADY_COMPLETED }),
      );
    }));
  });

  const markAndroidDone = (taskId: string): Promise<string> =>
    (
      module as unknown as {
        _markDone(id: string, operationId: string): Promise<string>;
      }
    )._markDone(taskId, 'native-tap');

  it('uses the Android tap ID for the completion of a past repeat copy', async () => {
    const id = getRepeatableTaskId('cfg-1', YESTERDAY_STR);
    taskServiceSpy.getByIdOnce$.and.returnValue(of(undefined as unknown as Task));
    taskRepeatCfgServiceSpy.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
      of(DAILY_CFG),
    );
    taskRepeatCfgServiceSpy.addCopyOfPastOccurrence.and.resolveTo(true);

    expect(await markAndroidDone(id)).toBe('completed');
    expect(taskRepeatCfgServiceSpy.addCopyOfPastOccurrence).toHaveBeenCalledOnceWith(
      'cfg-1',
      YESTERDAY_STR,
    );
    expect(storeSpy.dispatch).toHaveBeenCalledOnceWith(
      TaskSharedActions.updateTask({
        task: { id, changes: { isDone: true } },
        localOperationId: 'native-tap',
      }),
    );
    expect(taskServiceSpy.setDone).not.toHaveBeenCalled();
  });

  it('retries missing Android tasks but respects a refused copy of a known series', async () => {
    taskServiceSpy.getByIdOnce$.and.returnValue(of(undefined as unknown as Task));
    const id = getRepeatableTaskId('cfg-1', YESTERDAY_STR);
    expect(await markAndroidDone('pending-download')).toBe('missing');
    taskRepeatCfgServiceSpy.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
      of(undefined),
    );
    expect(await markAndroidDone(id)).toBe('missing');
    taskRepeatCfgServiceSpy.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
      of(DAILY_CFG),
    );
    expect(await markAndroidDone(id)).toBe('already-done');
    expect(storeSpy.dispatch).not.toHaveBeenCalled();
    expect(taskServiceSpy.setDone).not.toHaveBeenCalled();
  });

  // #12243: lazy creation never adds a copy for a past day once a newer
  // occurrence is due (daily opened a day later) or when overdue copies are
  // skipped, so the Done adds that day's copy and completes it, without waiting.
  [
    { cfg: DAILY_CFG, label: 'a daily series opened a day later' },
    {
      cfg: { ...WEEKLY_ON_YESTERDAY_CFG, skipOverdue: true },
      label: 'a series that skips overdue copies',
    },
  ].forEach(({ cfg, label }) => {
    it(`adds and completes the copy of a past occurrence that is never created, for ${label} (#12243)`, async () => {
      const yesterdayId = getRepeatableTaskId('cfg-1', YESTERDAY_STR);
      taskServiceSpy.getByIdOnce$.and.returnValue(of(undefined as unknown as Task));
      taskRepeatCfgServiceSpy.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
        of(cfg),
      );
      taskRepeatCfgServiceSpy.addCopyOfPastOccurrence.and.resolveTo(true);

      await handleIOSNotificationAction({
        actionId: NOTIFICATION_ACTION.DONE,
        notificationId: 1,
        extra: { relatedId: yesterdayId, reminderType: 'TASK' },
      });

      expect(taskServiceSpy.getByIdLive$).not.toHaveBeenCalled();
      expect(taskRepeatCfgServiceSpy.addCopyOfPastOccurrence).toHaveBeenCalledOnceWith(
        'cfg-1',
        YESTERDAY_STR,
      );
      expect(taskServiceSpy.setDone).toHaveBeenCalledOnceWith(yesterdayId);
      expect(snackServiceSpy.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.NOTIFICATION.TASK_MARKED_DONE }),
      );
    });
  });

  it('adds and completes an expected copy still missing after the wait (#12243)', fakeAsync(() => {
    const yesterdayId = getRepeatableTaskId('cfg-1', YESTERDAY_STR);
    taskServiceSpy.getByIdOnce$.and.returnValue(of(undefined as unknown as Task));
    taskServiceSpy.getByIdLive$.and.returnValue(NEVER);
    taskRepeatCfgServiceSpy.addCopyOfPastOccurrence.and.resolveTo(true);

    void handleIOSNotificationAction({
      actionId: NOTIFICATION_ACTION.DONE,
      notificationId: 1,
      extra: { relatedId: yesterdayId, reminderType: 'TASK' },
    });
    tick(15_001);

    expect(taskRepeatCfgServiceSpy.addCopyOfPastOccurrence).toHaveBeenCalledOnceWith(
      'cfg-1',
      YESTERDAY_STR,
    );
    expect(taskServiceSpy.setDone).toHaveBeenCalledOnceWith(yesterdayId);
    tick(0);
    expect(snackServiceSpy.open).toHaveBeenCalledWith(
      jasmine.objectContaining({ msg: T.NOTIFICATION.TASK_MARKED_DONE }),
    );
  }));
});

describe('ReminderModule _handleAfterDataLoaded gate (#8551)', () => {
  let module: ReminderModule;
  // ReplaySubject(1) mirrors the production gate's shareReplay(1): once it has
  // emitted, a later subscriber (i.e. a warm-resume event) gets the value
  // synchronously. A plain Subject would make post-gate events hang.
  let gate$: ReplaySubject<boolean>;

  const callHandleAfterDataLoaded = <V>(
    stream$: Observable<V>,
    handler: (val: V) => void,
  ): void =>
    (
      module as unknown as {
        _handleAfterDataLoaded: (s$: Observable<V>, h: (v: V) => void) => void;
      }
    )._handleAfterDataLoaded(stream$, handler);

  beforeEach(() => {
    gate$ = new ReplaySubject<boolean>(1);

    TestBed.configureTestingModule({
      providers: [
        ReminderModule,
        {
          provide: ReminderService,
          useValue: jasmine.createSpyObj('ReminderService', ['init'], {
            onRemindersActive$: NEVER,
          }),
        },
        {
          provide: MatDialog,
          useValue: jasmine.createSpyObj('MatDialog', ['open'], { openDialogs: [] }),
        },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
        {
          provide: UiHelperService,
          useValue: jasmine.createSpyObj('UiHelperService', ['focusApp']),
        },
        {
          provide: NotifyService,
          useValue: jasmine.createSpyObj('NotifyService', ['notify']),
        },
        {
          provide: LayoutService,
          useValue: jasmine.createSpyObj('LayoutService', ['isShowAddTaskBar']),
        },
        {
          provide: TaskService,
          useValue: jasmine.createSpyObj('TaskService', ['getByIdOnce$']),
        },
        {
          provide: TaskRepeatCfgService,
          useValue: jasmine.createSpyObj('TaskRepeatCfgService', [
            'getTaskRepeatCfgByIdAllowUndefined$',
            'addCopyOfPastOccurrence',
          ]),
        },
        {
          provide: SyncTriggerService,
          useValue: {
            afterInitialSyncDoneAndDataLoadedInitially$: gate$,
            afterInitialSyncDoneStrict$: NEVER,
          },
        },
        {
          provide: SyncWrapperService,
          useValue: jasmine.createSpyObj('SyncWrapperService', ['sync']),
        },
        { provide: Store, useValue: jasmine.createSpyObj('Store', ['dispatch']) },
        { provide: GlobalConfigService, useValue: { cfg: () => ({}) } },
        {
          provide: CapacitorReminderService,
          useValue: jasmine.createSpyObj('CapacitorReminderService', ['initialize'], {
            action$: NEVER,
          }),
        },
      ],
    });

    module = TestBed.inject(ReminderModule);
  });

  it('defers an event that arrives before data is loaded (cold-start race)', () => {
    const source$ = new Subject<string>();
    const handler = jasmine.createSpy('handler');

    callHandleAfterDataLoaded(source$, handler);

    // Mirrors a queued notification action replayed at cold start, before the
    // NgRx store is hydrated.
    source$.next('task-1');
    expect(handler).not.toHaveBeenCalled();

    // Data finished loading -> the buffered event is now released.
    gate$.next(true);
    expect(handler).toHaveBeenCalledOnceWith('task-1');
  });

  it('handles events immediately once data is already loaded (warm resume)', () => {
    const source$ = new Subject<string>();
    const handler = jasmine.createSpy('handler');

    callHandleAfterDataLoaded(source$, handler);
    gate$.next(true);

    source$.next('task-1');
    expect(handler).toHaveBeenCalledOnceWith('task-1');
  });

  it('preserves order for multiple events queued before data is loaded', () => {
    const source$ = new Subject<string>();
    const received: string[] = [];

    callHandleAfterDataLoaded(source$, (v: string) => received.push(v));

    source$.next('a');
    source$.next('b');
    source$.next('c');
    expect(received).toEqual([]);

    gate$.next(true);
    expect(received).toEqual(['a', 'b', 'c']);
  });
});

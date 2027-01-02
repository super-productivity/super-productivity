import { inject, Injector, NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReminderService } from './reminder.service';
import { MatDialog } from '@angular/material/dialog';
import { IS_ELECTRON, IS_ELECTRON_TOKEN } from '../../app.constants';
import {
  IS_NATIVE_PLATFORM,
  IS_IOS_NATIVE,
  IS_ANDROID_NATIVE,
} from '../../util/is-native-platform';
import {
  catchError,
  concatMap,
  delay,
  filter,
  first,
  mapTo,
  switchMap,
  map,
  pairwise,
  startWith,
  take,
  tap,
} from 'rxjs/operators';
import { UiHelperService } from '../ui-helper/ui-helper.service';
import { NotifyService } from '../../core/notify/notify.service';
import { DialogViewTaskRemindersComponent } from '../tasks/dialog-view-task-reminders/dialog-view-task-reminders.component';
import { throttle } from '../../util/decorators';
import { SyncTriggerService } from '../../imex/sync/sync-trigger.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { merge, of, timer, interval, firstValueFrom, Observable, timeout } from 'rxjs';
import { TaskService } from '../tasks/task.service';
import { SnackService } from '../../core/snack/snack.service';
import { T } from 'src/app/t.const';
import { TaskWithReminderData, Task } from '../tasks/task.model';
import { Store } from '@ngrx/store';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { GlobalConfigService } from '../config/global-config.service';
import { CapacitorReminderService } from '../../core/platform/capacitor-reminder.service';
import {
  NOTIFICATION_ACTION,
  NotificationActionEvent,
} from '../../core/platform/capacitor-notification.service';
import { Log } from '../../core/log';
import { IS_ANDROID_WEB_VIEW } from '../../util/is-android-web-view';
import { androidInterface } from '../android/android-interface';
import {
  AndroidReminderDoneService,
  REMINDER_DRAIN_BUDGET_MS,
  ReminderDoneResult,
} from '../android/android-reminder-done.service';
import { DateService } from '../../core/date/date.service';
import { startLoopingAlarm, stopLoopingAlarm } from '../../util/looping-alarm';
import { TaskRepeatCfgService } from '../task-repeat-cfg/task-repeat-cfg.service';
import { getNewestPossibleDueDate } from '../task-repeat-cfg/store/get-newest-possible-due-date.util';
import { getDbDateStr } from '../../util/get-db-date-str';
import { isRepeatCfgPaused } from '../task-repeat-cfg/is-repeat-cfg-paused.util';

const REMINDER_ALARM_SOUND = 'copper-bell-ding.mp3';
const SNOOZE_10M_MS = 10 * 60 * 1000;
const SNOOZE_1H_MS = 60 * 60 * 1000;
// Pre-scheduled reminders for repeatable tasks can fire for a predicted
// instance before the lazy creation has run (strict sync gate + 1s debounce).
// The margin covers slow initial syncs; re-queue the done natively instead if
// this ceiling ever proves too tight.
const REPEATABLE_DONE_MAX_WAIT_MS = 15000;
// `rpt_<cfgId>_<YYYY-MM-DD>`; YYYY-MM-DD strings compare chronologically.
const PREDICTED_INSTANCE_ID_REGEX = /^rpt_(.+)_(\d{4}-\d{2}-\d{2})$/;

/** A predicted repeat instance id for today or earlier, split into its parts. */
interface PastOrTodayOccurrence {
  repeatCfgId: string;
  day: string;
}

@NgModule({
  declarations: [],
  imports: [CommonModule],
})
export class ReminderModule {
  private readonly _reminderService = inject(ReminderService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _snackService = inject(SnackService);
  private readonly _uiHelperService = inject(UiHelperService);
  private readonly _notifyService = inject(NotifyService);
  private readonly _layoutService = inject(LayoutService);
  private readonly _taskService = inject(TaskService);
  private readonly _syncTriggerService = inject(SyncTriggerService);
  private readonly _store = inject(Store);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _capacitorReminderService = inject(CapacitorReminderService);
  private readonly _syncWrapperService = inject(SyncWrapperService);
  private readonly _dateService = inject(DateService);
  private readonly _taskRepeatCfgService = inject(TaskRepeatCfgService);
  private readonly _isElectron = inject(IS_ELECTRON_TOKEN);
  private readonly _injector = inject(Injector);

  constructor() {
    // Initialize reminder service (runs migration in background)
    this._reminderService.init();

    // Initialize platform-specific notification actions
    this._initIOSNotificationActions();
    this._initAndroidNotificationActions();

    // Strict gate: the lenient one skips the wait for SuperSync, which would pop
    // reminders already done/snoozed on another device. Capped and offline-safe.
    this._syncTriggerService.afterInitialSyncDoneStrict$
      .pipe(
        first(),
        delay(1000),
        concatMap(() =>
          this._reminderService.onRemindersActive$.pipe(
            // Drop reminders the user dismissed without acting on (backdrop /
            // Escape / Android back): they are in a short UI cooldown so the
            // worker (~10s tick) cannot immediately re-open the modal and freeze
            // the app. The cooldown is in-memory only — a cold start re-nudges.
            map((reminders) =>
              (reminders || []).filter((r) => {
                const remindAt = r.reminderData?.remindAt;
                return (
                  remindAt == null ||
                  !this._reminderService.isReminderUiSuppressed(r.id, remindAt)
                );
              }),
            ),
            // NOTE: we simply filter for open dialogs, as reminders are re-queried quite often
            filter(
              (reminders) =>
                this._matDialog.openDialogs.length === 0 && reminders.length > 0,
            ),
            // don't show reminders while add task bar is open
            switchMap((reminders: TaskWithReminderData[]) => {
              const isShowAddTaskBar = this._layoutService.isShowAddTaskBar();
              return isShowAddTaskBar
                ? merge(
                    // Wait for add task bar to close
                    interval(100).pipe(
                      map(() => this._layoutService.isShowAddTaskBar()),
                      filter((isShowAddTaskBarLive) => !isShowAddTaskBarLive),
                      take(1),
                    ),
                    // in case someone just forgot to close it
                    timer(10000),
                  ).pipe(first(), mapTo(reminders), delay(1000))
                : of(reminders);
            }),
          ),
        ),
      )
      .subscribe((reminders: TaskWithReminderData[]) => {
        const now = Date.now();
        const overdueReminders = reminders.filter(
          (r) => r.reminderData?.remindAt && r.reminderData.remindAt < now,
        );
        const futureReminders = reminders.filter(
          (r) => r.reminderData?.remindAt && r.reminderData.remindAt >= now,
        );

        Log.log('=== REMINDER DIALOG TRIGGER ===', {
          platform: IS_ANDROID_NATIVE ? 'Android' : IS_ELECTRON ? 'Electron' : 'Web',
          reminderCount: reminders.length,
          overdueCount: overdueReminders.length,
          futureCount: futureReminders.length,
          reminders: reminders.map((r) => ({
            id: r.id.substring(0, 8),
            remindAt: r.reminderData?.remindAt
              ? new Date(r.reminderData.remindAt).toISOString()
              : 'unknown',
            isOverdue: r.reminderData?.remindAt ? r.reminderData.remindAt < now : false,
          })),
          willShowNotification: !IS_NATIVE_PLATFORM,
          willShowDialog: !IS_ANDROID_NATIVE || overdueReminders.length > 0,
        });

        const cfg = this._globalConfigService.cfg();
        const isAlarm = this._isElectron && !!cfg?.reminder?.useAlarmStyleReminders;

        if (this._isElectron && (cfg?.reminder?.isFocusWindow || isAlarm)) {
          this._uiHelperService.focusAppAfterNotification({ isReminder: true });
        }

        this._showNotification(reminders);

        // On Android:
        // - Future reminders: Native AlarmManager handles them (skip dialog)
        // - Overdue reminders: No native notification exists (show dialog)
        if (
          IS_ANDROID_NATIVE &&
          futureReminders.length > 0 &&
          overdueReminders.length === 0
        ) {
          Log.log(
            '⏭️  SKIPPING dialog on Android - all reminders are future, native notifications will handle them',
          );
          return;
        }

        if (IS_ANDROID_NATIVE && overdueReminders.length > 0) {
          Log.log(
            '📱 SHOWING dialog on Android for overdue reminders (no native notification exists)',
            {
              overdueCount: overdueReminders.length,
              futureCount: futureReminders.length,
            },
          );
        }

        const oldest = reminders[0];
        const taskId = oldest.id;

        if (this._taskService.currentTaskId() === taskId) {
          this._snackService.open({
            type: 'CUSTOM',
            msg: T.F.REMINDER.S_ACTIVE_TASK_DUE,
            translateParams: {
              title: oldest.title,
            },
            config: {
              // show for longer
              duration: 20000,
            },
            ico: oldest.isDeadlineReminder ? 'flag' : 'alarm',
          });
          // Dismiss the reminder for the current task
          if (oldest.isDeadlineReminder) {
            // Clear deadlineRemindAt but keep the deadline date
            this._store.dispatch(TaskSharedActions.clearDeadlineReminder({ taskId }));
          } else {
            this._store.dispatch(
              TaskSharedActions.dismissReminderOnly({
                id: taskId,
              }),
            );
          }
        } else {
          const dialogRef = this._matDialog.open(DialogViewTaskRemindersComponent, {
            restoreFocus: true,
            // Backdrop click / Escape closes the dialog. Deadline reminders are
            // cleared on destroy; scheduled reminders stay active and the worker
            // re-shows them until the user acts on them.
            data: {
              reminders,
            },
          });
          if (isAlarm) {
            // Rings until the dialog closes, however the reminders were handled.
            const alarm = startLoopingAlarm(
              REMINDER_ALARM_SOUND,
              cfg?.sound?.volume || 0,
            );
            dialogRef.afterClosed().subscribe(() => alarm.then(stopLoopingAlarm));
          }
        }
      });
  }

  @throttle(60000)
  private _showNotification(reminders: TaskWithReminderData[]): void {
    // Skip on native platforms (iOS/Android) - native scheduled notifications handle this
    if (IS_NATIVE_PLATFORM) {
      return;
    }

    const isMultiple = reminders.length > 1;
    const title = isMultiple
      ? '"' +
        reminders[0].title +
        '" and ' +
        (reminders.length - 1) +
        ' other tasks are due.'
      : reminders[0].title;
    const tag = reminders.reduce((acc, reminder) => acc + '_' + reminder.id, '');

    this._notifyService
      .notify({
        title,
        // prevents multiple notifications on mobile
        tag,
        requireInteraction: true,
      })
      .then();
  }

  /**
   * Initialize iOS notification action handling.
   * Registers action types and subscribes to action events.
   */
  private _initIOSNotificationActions(): void {
    if (!IS_IOS_NATIVE) {
      return;
    }

    // Initialize the Capacitor reminder service (registers action types)
    this._capacitorReminderService.initialize().then(() => {
      Log.log('ReminderModule: iOS notification actions initialized');
    });

    // Handle notification action events (gated on the initial data load — see
    // _handleAfterDataLoaded / #8551).
    this._handleAfterDataLoaded(
      this._capacitorReminderService.action$,
      (event: NotificationActionEvent) => this._handleIOSNotificationAction(event),
    );
  }

  /**
   * Subscribe to a notification-action stream, but defer handling of each event
   * until the initial data load (and initial sync, mirroring the reminder dialog
   * gate) has completed.
   *
   * On cold start these events are delivered before the NgRx store is hydrated
   * from persistence. Reading the task that early makes getByIdOnce$() return
   * undefined, which the done/tap handlers treat as "task already done" and
   * silently drop the action — so a task marked done from the notification
   * reappears as not-done on open (#8551).
   *
   * We subscribe immediately (rather than gating the subscription itself) so no
   * event from a non-buffering Subject — e.g. the iOS action$ — is missed while
   * we wait. concatMap preserves event order and, once data is loaded, lets each
   * event through without further delay.
   */
  private _handleAfterDataLoaded<T>(
    stream$: Observable<T>,
    handler: (val: T) => void,
  ): void {
    stream$
      .pipe(
        concatMap((val) =>
          this._syncTriggerService.afterInitialSyncDoneAndDataLoadedInitially$.pipe(
            first(),
            map(() => val),
          ),
        ),
      )
      .subscribe(handler);
  }

  /**
   * Handle iOS notification action (Done, Snooze 10m, Snooze 1h).
   */
  private async _handleIOSNotificationAction(
    event: NotificationActionEvent,
  ): Promise<void> {
    const taskId = event.extra?.['relatedId'] as string | undefined;
    const reminderType = event.extra?.['reminderType'] as string | undefined;
    if (!taskId) {
      Log.warn('ReminderModule: No task ID in notification action', {
        actionId: event.actionId,
        notificationId: event.notificationId,
        extraKeys: Object.keys(event.extra ?? {}),
      });
      return;
    }

    Log.log('ReminderModule: Handling iOS notification action', {
      actionId: event.actionId,
      taskId,
    });

    if (
      event.actionId === NOTIFICATION_ACTION.SNOOZE_10M ||
      event.actionId === NOTIFICATION_ACTION.SNOOZE_1H
    ) {
      const task = await firstValueFrom(this._taskService.getByIdOnce$(taskId));
      if (task) {
        const snoozeMs =
          event.actionId === NOTIFICATION_ACTION.SNOOZE_10M
            ? SNOOZE_10M_MS
            : SNOOZE_1H_MS;
        this._dispatchSnooze(task, Date.now() + snoozeMs, reminderType);
        Log.log('ReminderModule: Task snoozed via iOS notification', {
          taskId,
          snoozeMs,
        });
      }
    } else if (event.actionId === NOTIFICATION_ACTION.DONE) {
      await this._handleDoneAction(taskId);
    } else {
      // Tap on notification body (actionId is 'tap' in Capacitor)
      await this._handleTapAction(taskId, reminderType);
    }
  }

  /**
   * Initialize Android notification action handling.
   * Subscribes to reminder tap and done events from the native bridge.
   */
  private _initAndroidNotificationActions(): void {
    if (!IS_ANDROID_WEB_VIEW) {
      return;
    }

    // Defer handling until the store is hydrated — see _handleAfterDataLoaded /
    // #8551. On cold start these queued actions are replayed from ReplaySubjects
    // the moment we subscribe, which is before persistence has loaded.
    this._handleAfterDataLoaded(androidInterface.onReminderTap$, (event) => {
      if (typeof event === 'string') {
        this._handleTapAction(event);
      } else {
        this._handleTapAction(event.taskId, event.reminderType);
      }
    });

    if (
      androidInterface.peekReminderDoneQueue &&
      androidInterface.acknowledgeReminderDone
    ) {
      const done = this._injector.get(AndroidReminderDoneService);
      const idle = { synced: false, request: undefined, deadline: undefined };
      const notification = (
        request: string | undefined | null,
      ): { synced: boolean; request: string | undefined | null; deadline?: number } => ({
        synced: false,
        request,
        deadline: request ? performance.now() + REMINDER_DRAIN_BUDGET_MS : undefined,
      });
      merge(
        androidInterface.onResume$.pipe(mapTo(idle)),
        androidInterface.onReminderDoneDrainRequest$.pipe(map(notification)),
        this._syncWrapperService.syncState$.pipe(
          pairwise(),
          filter(
            ([previous, current]) => previous === 'SYNCING' && current === 'IN_SYNC',
          ),
          mapTo({ ...idle, synced: true }),
        ),
      )
        .pipe(
          startWith(notification(androidInterface.getActiveReminderDoneRequest?.())),
          tap(({ request }) => {
            if (request) void done.checkStorage(androidInterface, request);
          }),
          concatMap(async ({ synced, request, deadline }) => {
            try {
              await firstValueFrom(
                this._syncTriggerService.afterInitialSyncDoneAndDataLoadedInitially$,
              );
              await done.drain(
                androidInterface,
                (taskId, operationId) => this._markDone(taskId, operationId),
                synced,
                deadline,
              );
            } finally {
              if (request) {
                androidInterface.finishReminderDoneDrain?.(request);
              }
            }
          }),
        )
        .subscribe();
    } else {
      this._handleAfterDataLoaded(androidInterface.onReminderDone$, (taskId: string) => {
        this._handleDoneAction(taskId);
      });
    }

    this._handleAfterDataLoaded(androidInterface.onReminderSnooze$, (event) => {
      this._handleSnoozeAction(event.taskId, event.newRemindAt, event.reminderType);
    });
  }

  /**
   * Handle notification tap: sync, then navigate to task or show "already done".
   */
  private async _handleTapAction(taskId: string, reminderType?: string): Promise<void> {
    Log.log('ReminderModule: Handling notification tap', { taskId });
    try {
      await this._syncWrapperService.sync();
    } catch {
      // Continue even if sync fails
    }

    const task = await firstValueFrom(this._taskService.getByIdOnce$(taskId));
    if (!task || task.isDone) {
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.NOTIFICATION.TASK_ALREADY_COMPLETED,
      });
      return;
    }

    // Only a reminder that is due can be the one this notification showed. One
    // still ahead was set after the notification fired (e.g. rescheduled on
    // another device, or a tap Android replays when it recreates the app), so
    // the tap must not delete it.
    const isDue = (remindAt?: number | null): boolean =>
      typeof remindAt === 'number' && remindAt <= Date.now();
    if (reminderType === 'DEADLINE') {
      if (isDue(task.deadlineRemindAt)) {
        this._store.dispatch(TaskSharedActions.clearDeadlineReminder({ taskId }));
      }
    } else if (reminderType !== 'DUE_DATE' && isDue(task.remindAt)) {
      this._store.dispatch(TaskSharedActions.dismissReminderOnly({ id: taskId }));
    }
    try {
      this._taskService.focusTask(taskId);
    } catch (e) {
      Log.warn('ReminderModule: Could not focus task after notification tap', e);
    }
  }

  /**
   * Handle "Done" action: sync, then mark task done or show "already done".
   */
  private async _handleDoneAction(taskId: string): Promise<void> {
    Log.log('ReminderModule: Handling done action', { taskId });
    try {
      await this._syncWrapperService.sync();
    } catch {
      // Continue even if sync fails
    }

    const isMarkedDone = (await this._markDone(taskId)) === 'completed';
    this._snackService.open({
      type: 'SUCCESS',
      msg: isMarkedDone
        ? T.NOTIFICATION.TASK_MARKED_DONE
        : T.NOTIFICATION.TASK_ALREADY_COMPLETED,
    });
  }

  private async _markDone(
    taskId: string,
    operationId?: string,
  ): Promise<ReminderDoneResult> {
    const occurrence = this._getPastOrTodayOccurrence(taskId);
    const task = await this._getDoneActionTask(taskId, occurrence);
    if (task?.isDone) {
      return 'already-done';
    }
    // #12243: the copy of a past occurrence is not always created (e.g. a
    // daily task opened a day later); then add it first, as the series would.
    const isCopyAdded =
      !task &&
      !!occurrence &&
      (await this._taskRepeatCfgService.addCopyOfPastOccurrence(
        occurrence.repeatCfgId,
        occurrence.day,
      ));
    if (!task && !isCopyAdded) {
      // A synced reminder can reach Android before its task or repeat config.
      // A known series can also reject a skipped, paused or archived copy.
      if (operationId && occurrence) {
        const cfg = await firstValueFrom(
          this._taskRepeatCfgService.getTaskRepeatCfgByIdAllowUndefined$(
            occurrence.repeatCfgId,
          ),
        );
        if (cfg) return 'already-done';
      }
      return 'missing';
    }
    if (operationId) {
      this._store.dispatch(
        TaskSharedActions.updateTask({
          task: { id: taskId, changes: { isDone: true } },
          localOperationId: operationId,
        }),
      );
    } else {
      this._taskService.setDone(taskId);
    }
    if (isCopyAdded) {
      // taskCreatedSnack$ opens its snack one macrotask after addTask; yield
      // so the caller's Done confirmation replaces it, not the other way round.
      await new Promise((resolve) => setTimeout(resolve));
    }
    return 'completed';
  }

  /**
   * Predicted instance ids have the shape `rpt_<cfgId>_<dayStr>`
   * (getRepeatableTaskId). A future day is never created, so it is left out.
   * todayStr() is deliberately the LOGICAL day: it must match the day
   * addAllDueToday creates the instance for.
   */
  private _getPastOrTodayOccurrence(taskId: string): PastOrTodayOccurrence | undefined {
    const match = PREDICTED_INSTANCE_ID_REGEX.exec(taskId);
    if (!match || match[2] > this._dateService.todayStr()) {
      return undefined;
    }
    return { repeatCfgId: match[1], day: match[2] };
  }

  /**
   * Resolve the task for a Done action, tolerating a pending repeatable
   * instance.
   *
   * Reminders for repeatable tasks are natively pre-scheduled for predicted
   * instances (`rpt_<cfgId>_<dayStr>`, #7850) before the task entity exists.
   * The instance is created lazily only after the strict initial-sync gate
   * plus a 1s debounce (TaskDueEffects#createRepeatableTasksAndAddDueToday$),
   * so a Done tap on a cold start can beat creation; a one-shot read then
   * returns undefined and the #8551 guard would drop the done as "already
   * completed" while the unchecked instance appears right after (#10077).
   *
   * Lazy creation materializes the newest occurrence up to today, which can
   * be an overdue day when the app was not opened on the due day (#12185), so
   * the bounded wait also covers that day. Any other past occurrence is never
   * created, so it is not waited for (#12243).
   */
  private async _getDoneActionTask(
    taskId: string,
    occurrence: PastOrTodayOccurrence | undefined,
  ): Promise<Task | undefined> {
    const task = await firstValueFrom(this._taskService.getByIdOnce$(taskId));
    if (task || !occurrence || !(await this._isCreatedLazily(occurrence))) {
      return task;
    }

    return await firstValueFrom(
      this._taskService.getByIdLive$(taskId).pipe(
        filter((t): t is Task => !!t),
        take(1),
        timeout(REPEATABLE_DONE_MAX_WAIT_MS),
        catchError(() => of(undefined)),
      ),
    );
  }

  /**
   * Whether lazy creation (addAllDueToday) would add the copy for this day:
   * today's, or the newest occurrence when overdue copies are not skipped.
   * A wrong guess only costs time: a miss here adds the done copy right away,
   * and a copy still missing after the wait gets added too.
   */
  private async _isCreatedLazily({
    repeatCfgId,
    day,
  }: PastOrTodayOccurrence): Promise<boolean> {
    if (day === this._dateService.todayStr()) {
      return true;
    }
    const cfg = await firstValueFrom(
      this._taskRepeatCfgService.getTaskRepeatCfgByIdAllowUndefined$(repeatCfgId),
    );
    if (
      !cfg ||
      isRepeatCfgPaused(cfg, day, this._dateService.todayStr()) ||
      cfg.skipOverdue
    ) {
      return false;
    }
    const newest = getNewestPossibleDueDate(cfg, this._dateService.getLogicalTodayDate());
    return !!newest && getDbDateStr(newest) === day;
  }

  /**
   * Handle snooze from Android notification: update NgRx state to match native alarm.
   */
  private async _handleSnoozeAction(
    taskId: string,
    newRemindAt: number,
    reminderType?: string,
  ): Promise<void> {
    Log.log('ReminderModule: Handling snooze action from Android', {
      taskId,
      newRemindAt,
    });
    try {
      await this._syncWrapperService.sync();
    } catch {
      // Continue even if sync fails
    }

    const task = await firstValueFrom(this._taskService.getByIdOnce$(taskId));
    if (!task || task.isDone) {
      return;
    }
    this._dispatchSnooze(task, newRemindAt, reminderType);
  }

  /**
   * A deadline snooze moves only the deadline reminder; anything else
   * reschedules the task's own reminder.
   */
  private _dispatchSnooze(task: Task, newRemindAt: number, reminderType?: string): void {
    if (reminderType === 'DEADLINE') {
      // Deadline removed meanwhile (e.g. via sync): setDeadline would store an
      // orphan deadlineRemindAt without a deadline.
      if (typeof task.deadlineWithTime !== 'number' && !task.deadlineDay) {
        return;
      }
      // setDeadline enforces mutual exclusivity between deadlineDay and
      // deadlineWithTime — passing both would null the day. Forward only the
      // more specific field (deadlineWithTime) when present.
      this._store.dispatch(
        TaskSharedActions.setDeadline({
          taskId: task.id,
          ...(typeof task.deadlineWithTime === 'number'
            ? { deadlineWithTime: task.deadlineWithTime }
            : task.deadlineDay
              ? { deadlineDay: task.deadlineDay }
              : {}),
          deadlineRemindAt: newRemindAt,
          // The deadline itself is unchanged, so "Deadline set" would mislead.
          isSkipSnack: true,
          isIndirectDateChange: true,
        }),
      );
    } else {
      this._store.dispatch(
        TaskSharedActions.reScheduleTaskWithTime({
          task,
          remindAt: newRemindAt,
          dueWithTime: task.dueWithTime ?? newRemindAt,
          isMoveToBacklog: false,
          isIndirectDateChange: true,
        }),
      );
    }
  }
}

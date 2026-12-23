import { inject, Injectable, InjectionToken } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { createEffect } from '@ngrx/effects';
import {
  debounceTime,
  distinctUntilChanged,
  filter,
  map,
  switchMap,
  tap,
} from 'rxjs/operators';
import {
  combineLatest,
  EMPTY,
  from,
  identity,
  merge,
  MonoTypeOperatorFunction,
  Observable,
  of,
  timer,
} from 'rxjs';
import { SnackService } from '../../../core/snack/snack.service';
import { Log } from '../../../core/log';
import { DateService } from '../../../core/date/date.service';
import { generateNotificationId } from '../../android/android-notification-id.util';
import {
  androidInterface,
  hasTypedReminderActions,
} from '../../android/android-interface';
import { iosInterface } from '../../ios/ios-interface';
import { IS_ANDROID_WEB_VIEW } from '../../../util/is-android-web-view';
import { IS_IOS_NATIVE } from '../../../util/is-native-platform';
import { Store } from '@ngrx/store';
import {
  selectAllTasksWithReminder,
  selectAllTasksWithDeadlineReminder,
  selectRepeatCfgIdsWithUndoneInstance,
  selectUndoneTasksWithDueDayNoReminder,
} from '../../tasks/store/task.selectors';
import { CapacitorReminderService } from '../../../core/platform/capacitor-reminder.service';
import { CapacitorPlatformService } from '../../../core/platform/capacitor-platform.service';
import { IOS_REMINDER_BUDGET } from '../../../core/platform/ios-reminder-budget';
import { GlobalConfigService } from '../../config/global-config.service';
import { ReminderConfig } from '../../config/global-config.model';
import { selectActiveTaskRepeatCfgs } from '../../task-repeat-cfg/store/task-repeat-cfg.selectors';
import {
  getUpcomingRepeatReminders,
  REPEAT_LOOKAHEAD_DAYS,
  REPEAT_MAX_SCHEDULED,
} from '../../task-repeat-cfg/get-upcoming-repeat-reminders';
import { getDueDateNotificationOffsetMs } from '../due-date-notification-offset';
import { SyncProviderId } from '../../../op-log/sync-providers/provider.const';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';
import { LS } from '../../../core/persistence/storage-keys.const';
import { loadArmedIds, loadArmedTriggers, saveArmed } from '../armed-reminder-store';
import { Task } from '../../tasks/task.model';
import { T } from '../../../t.const';
import { FocusModeService } from '../../focus-mode/focus-mode.service';

const DELAY_PERMISSIONS = 2000;
const DELAY_SCHEDULE = 5000;

// Lookahead and cap live in get-upcoming-repeat-reminders.ts so the Android
// background worker can port the same function. iOS holds 64 pending
// notifications per app, so one budget picks what is armed there, soonest
// first across every reminder effect (see ios-reminder-budget.ts). Recurring
// reminders are offered far enough ahead to fill its free slots: a daily
// config alone fills the budget in this many days.
const IOS_REPEAT_LOOKAHEAD_DAYS = IOS_REMINDER_BUDGET;

// Settle window for the recurring-reminder scheduler. Instance creation
// dispatches addTask → updateTaskRepeatCfg → scheduleTaskWithTime back-to-back,
// which the store surfaces as several intermediate emissions. Debouncing
// collapses that burst so the effect only ever evaluates the SETTLED state —
// otherwise it can observe the transient "config advanced but remindAt not yet
// set" state and cancel an alarm that is about to graduate into a real instance.
const REPEAT_RESCHEDULE_DEBOUNCE = 1000;

/** Emits when the app returns to the foreground. A token so tests can drive it. */
export const REMINDER_RESCHEDULE_ON_RESUME = new InjectionToken<Observable<unknown>>(
  'REMINDER_RESCHEDULE_ON_RESUME',
  {
    providedIn: 'root',
    factory: () =>
      IS_ANDROID_WEB_VIEW
        ? androidInterface.onResume$
        : IS_IOS_NATIVE
          ? iosInterface.onResume$
          : EMPTY,
  },
);

// Same tasks in the same order, equal in every field an effect schedules from.
const isSameTaskFields =
  (fields: readonly (keyof Task)[]) =>
  (prev: Task[], curr: Task[]): boolean =>
    prev.length === curr.length &&
    prev.every((task, i) => fields.every((field) => task[field] === curr[i][field]));

@Injectable()
export class MobileNotificationEffects {
  private _snackService = inject(SnackService);
  private _store = inject(Store);
  private _reminderService = inject(CapacitorReminderService);
  private _platformService = inject(CapacitorPlatformService);
  private _globalConfigService = inject(GlobalConfigService);
  private _dateService = inject(DateService);
  private _dataInitStateService = inject(DataInitStateService);
  private _focusModeService = inject(FocusModeService);
  private _shouldShowTaskReminders$ = toObservable(
    this._focusModeService.shouldShowTaskReminders,
  ).pipe(distinctUntilChanged());
  private _focusModeTaskId$ = toObservable(this._focusModeService.focusModeTaskId).pipe(
    distinctUntilChanged(),
  );
  // Single-shot guard so we don't spam the user with duplicate warnings.
  private _hasShownNotificationWarning = false;
  // Track scheduled reminder IDs to cancel removed ones. Seeded from the
  // previous run (see armed-reminder-store) so removals while closed cancel too.
  private _scheduledReminderIds = loadArmedIds(LS.MOBILE_ARMED_REMINDER_IDS);
  // Track scheduled due-date notification IDs separately
  private _scheduledDueDateIds = loadArmedIds(LS.MOBILE_ARMED_DUE_DATE_IDS);
  private _hasClearedStaleDueDateAlarms = false;
  // Track scheduled deadline reminders separately: taskId → triggerAtMs, so a
  // pending alarm can be told apart from one that already fired
  private _scheduledDeadlineIds = loadArmedTriggers(LS.MOBILE_ARMED_DEADLINE_IDS);
  // Track pre-scheduled recurring reminders (predicted task instance id →
  // triggerAtMs), so an alarm that already fired is not cancelled — on Android
  // that would dismiss its shown notification before the instance exists.
  private _scheduledRepeatReminderIds = loadArmedTriggers(
    LS.MOBILE_ARMED_REPEAT_REMINDER_IDS,
  );

  // Narrowed cfg slice so the scheduling effects only re-run on reminder-config
  // changes, not on every unrelated global-config edit (theme, sync, etc.).
  // Reference equality is sufficient: NgRx reducers preserve slice references
  // when that slice is untouched.
  private _reminderCfg$: Observable<ReminderConfig | undefined> =
    this._globalConfigService.cfg$.pipe(
      map((c) => c?.reminder),
      distinctUntilChanged(),
    );

  // Wait for hydration: with tracking seeded from the previous run, a pass over
  // the still-empty store would cancel every armed alarm.
  private _afterDataLoaded$: Observable<boolean> = timer(DELAY_SCHEDULE).pipe(
    switchMap(() => this._dataInitStateService.isAllDataLoadedInitially$),
  );

  // Every pass runs again when the app comes back to the foreground with the
  // notification permission granted. Android passes skip unchanged reminders
  // (see _onScheduleFieldChange) and the recurring one reads only ids, so this
  // is what retries a pass that lacked the permission (granted in system
  // settings meanwhile) or failed, re-arms due-day alarms, which are local
  // clock times, after a time-zone change, and moves the recurring lookahead
  // forward. Without the permission a pass asks for it, and on Android the
  // permission dialog itself pauses and resumes the app, so resume passes would
  // keep asking; the state is read here without asking.
  private _onStartAndResume$: Observable<unknown> = merge(
    of(undefined),
    inject(REMINDER_RESCHEDULE_ON_RESUME).pipe(
      switchMap(() => from(this._reminderService.getPermissionState())),
      filter((state) => state === 'granted'),
    ),
  );

  // Only SuperSync alarms run a stale-check GET on firing, so only SuperSync
  // users gain from the due-date offset — everyone else would just be delayed.
  private _isSuperSyncActive$: Observable<boolean> = this._globalConfigService.cfg$.pipe(
    map((c) => !!c?.sync?.isEnabled && c.sync.syncProvider === SyncProviderId.SuperSync),
    distinctUntilChanged(),
  );

  /**
   * Check notification permissions on startup for mobile platforms.
   * Shows a warning if permissions are not granted.
   */
  askPermissionsIfNotGiven$ =
    this._platformService.isNative &&
    createEffect(
      () =>
        timer(DELAY_PERMISSIONS).pipe(
          tap(async () => {
            try {
              // Read the permission STATE without prompting. The OS dialog is
              // requested lazily on the first real schedule (see
              // CapacitorReminderService.initialize()), which yields better grant
              // rates than an unprompted launch-time prompt. Only nag here when
              // the user has *explicitly* denied — 'prompt' means we simply
              // haven't asked yet, so stay silent and let the lazy prompt run
              // when a reminder actually needs scheduling. (#8120)
              const permissionState = await this._reminderService.getPermissionState();
              // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
              Log.log('MobileEffects: initial permission check', { permissionState });
              if (permissionState === 'denied') {
                this._notifyPermissionIssue();
                return;
              }
              // Deliberately no exact-alarm prompt anywhere in these effects: a
              // denied "Alarms & reminders" permission is surfaced calmly by
              // <exact-alarm-hint> where reminders are set (#9648, #10684).
            } catch (error) {
              Log.err(error);
              this._notifyPermissionIssue(error?.toString());
            }
          }),
        ),
      {
        dispatch: false,
      },
    );

  /**
   * Schedule reminders for tasks with remindAt set.
   * Works on both iOS and Android.
   *
   * SYNC-SAFE: This effect is intentionally safe during sync/hydration because:
   * - dispatch: false - no store mutations, only native API calls
   * - We WANT notifications scheduled for synced tasks (user-facing functionality)
   * - Native scheduling calls are idempotent - rescheduling the same reminder is harmless
   * - Cancellation of removed reminders correctly handles tasks deleted via sync
   * - Reacts to reminder-config and Focus Mode visibility changes so either
   *   control cancels or re-arms task reminder alarms immediately
   */
  scheduleNotifications$ =
    this._platformService.isNative &&
    createEffect(
      () =>
        this._afterDataLoaded$.pipe(
          switchMap(() =>
            combineLatest([
              this._store
                .select(selectAllTasksWithReminder)
                .pipe(this._onScheduleFieldChange(['id', 'remindAt', 'title'])),
              this._reminderCfg$,
              this._shouldShowTaskReminders$,
              this._focusModeTaskId$,
              this._onStartAndResume$,
            ]),
          ),
          tap(async (values) => {
            const [
              tasksWithReminders,
              reminderCfg,
              shouldShowTaskReminders,
              focusModeTaskId,
            ] = values;
            try {
              // Without this, alarms scheduled on prior ticks keep firing on Android
              // via AlarmManager even after the user disables reminders.
              if (reminderCfg?.disableReminders) {
                for (const previousId of this._scheduledReminderIds) {
                  const notificationId = generateNotificationId(previousId);
                  await this._reminderService.cancelReminder(notificationId);
                }
                this._scheduledReminderIds.clear();
                return;
              }

              const remindersToSchedule = (tasksWithReminders || []).filter(
                (task) => shouldShowTaskReminders || task.id === focusModeTaskId,
              );
              const currentReminderIds = new Set(remindersToSchedule.map((t) => t.id));

              // Cancel reminders that are no longer in the list
              for (const previousId of this._scheduledReminderIds) {
                if (!currentReminderIds.has(previousId)) {
                  const notificationId = generateNotificationId(previousId);
                  Log.log('MobileEffects: cancelling removed reminder', {
                    relatedId: previousId,
                    notificationId,
                  });
                  await this._reminderService.cancelReminder(notificationId);
                }
              }

              if (remindersToSchedule.length === 0) {
                this._scheduledReminderIds.clear();
                return;
              }

              Log.log('MobileEffects: scheduling reminders', {
                reminderCount: remindersToSchedule.length,
                platform: this._platformService.platform,
              });

              // Ensure permissions are granted
              const hasPermission = await this._reminderService.ensurePermissions();
              if (!hasPermission) {
                this._notifyPermissionIssue();
                return;
              }

              // Schedule each reminder using the platform-appropriate method
              for (const task of remindersToSchedule) {
                // Skip reminders that are already in the past (already fired)
                // These will be handled by the dialog when the user opens the app
                if (task.remindAt! < Date.now()) {
                  continue;
                }

                const id = generateNotificationId(task.id);
                await this._reminderService.scheduleReminder({
                  notificationId: id,
                  reminderId: task.id,
                  relatedId: task.id,
                  title: task.title,
                  reminderType: 'TASK',
                  triggerAtMs: task.remindAt!,
                });
              }

              // Update tracked IDs
              this._scheduledReminderIds = currentReminderIds;

              Log.log('MobileEffects: scheduled reminders', {
                reminderCount: remindersToSchedule.length,
                platform: this._platformService.platform,
              });
            } catch (error) {
              Log.err(error);
              this._notifyPermissionIssue(error?.toString());
            } finally {
              saveArmed(LS.MOBILE_ARMED_REMINDER_IDS, this._scheduledReminderIds);
            }
          }),
        ),
      {
        dispatch: false,
      },
    );

  /**
   * Pre-schedule native reminders for UPCOMING timed recurring task occurrences,
   * before their task instances exist (#7850).
   *
   * Why this is needed: recurring task instances are created by foreground NgRx
   * logic on logical-day changes (TaskDueEffects). While the mobile app is
   * closed the JS runtime is frozen, so that logic never runs and the next
   * occurrence's `remindAt` task — the entity scheduleNotifications$ keys off —
   * is never created. The OS alarm therefore never gets registered and the
   * notification is missed.
   *
   * We schedule directly from the repeat configs using the SAME deterministic
   * task id (`rpt_<cfgId>_<dayStr>`), and therefore the SAME notification id,
   * that scheduleNotifications$ will use once the real instance materialises.
   * The two paths are thus idempotent: when the instance is created the alarm
   * is simply overwritten — never doubled.
   *
   * SYNC-SAFE: same rationale as scheduleNotifications$ — dispatch:false (no
   * store mutations), native calls only, idempotent scheduling.
   *
   * The debounce is load-bearing for correctness, not just throttling: it lets
   * the effect skip the transient mid-creation states so the live-reminder guard
   * below never cancels an about-to-graduate alarm (see REPEAT_RESCHEDULE_DEBOUNCE).
   */
  scheduleRepeatReminders$ =
    this._platformService.isNative &&
    createEffect(
      () =>
        this._afterDataLoaded$.pipe(
          switchMap(() =>
            combineLatest([
              this._store.select(selectActiveTaskRepeatCfgs),
              // Only the ids are read. Unfiltered, every 1 Hz tracking tick
              // resets the debounce below, so it rarely fires while tracking.
              this._store
                .select(selectAllTasksWithReminder)
                .pipe(distinctUntilChanged(isSameTaskFields(['id']))),
              this._reminderCfg$,
              this._store
                .select(selectRepeatCfgIdsWithUndoneInstance)
                .pipe(distinctUntilChanged((a, b) => a.join() === b.join())),
              this._shouldShowTaskReminders$,
              this._focusModeTaskId$,
              this._onStartAndResume$,
            ]),
          ),
          debounceTime(REPEAT_RESCHEDULE_DEBOUNCE),
          tap(async (values) => {
            const [
              cfgs,
              tasksWithReminders,
              reminderCfg,
              openCfgIds,
              shouldShowTaskReminders,
              focusModeTaskId,
            ] = values;
            try {
              if (reminderCfg?.disableReminders) {
                for (const previousId of this._scheduledRepeatReminderIds.keys()) {
                  await this._reminderService.cancelReminder(
                    generateNotificationId(previousId),
                  );
                }
                this._scheduledRepeatReminderIds.clear();
                return;
              }

              const now = Date.now();
              const isIOS = this._platformService.isIOS();
              const upcomingAll = getUpcomingRepeatReminders(
                cfgs,
                now,
                this._dateService.getStartOfNextDayDiffMs(),
                {
                  lookaheadDays: isIOS
                    ? IOS_REPEAT_LOOKAHEAD_DAYS
                    : REPEAT_LOOKAHEAD_DAYS,
                  maxScheduled: isIOS ? IOS_REMINDER_BUDGET : REPEAT_MAX_SCHEDULED,
                  soonestFirst: isIOS,
                  armableWaitCfgIds: new Set(
                    (cfgs || [])
                      .filter((c) => c.waitForCompletion && !openCfgIds.includes(c.id))
                      .map((c) => c.id),
                  ),
                },
              );
              const upcoming = upcomingAll.filter(
                ({ taskId }) => shouldShowTaskReminders || taskId === focusModeTaskId,
              );
              const current = new Map(upcoming.map((u) => [u.taskId, u.triggerAtMs]));

              // IDs whose real instance already exists with a live reminder.
              // scheduleNotifications$ owns those alarms under the SAME
              // notification id, so we must NOT cancel them when they leave our
              // upcoming set (which happens the moment an occurrence's instance
              // is created) — doing so would kill a live reminder.
              const liveReminderIds = new Set(
                (tasksWithReminders || [])
                  .filter(
                    (task) => shouldShowTaskReminders || task.id === focusModeTaskId,
                  )
                  .map((t) => t.id),
              );

              // `rpt_<cfgId>_` of each active config: an id minus its
              // YYYY-MM-DD suffix tells whether its config still exists.
              const activeIdPrefixes = new Set((cfgs || []).map((c) => `rpt_${c.id}_`));
              for (const [previousId, triggerAtMs] of this._scheduledRepeatReminderIds) {
                // A fired alarm of an existing config is left alone (its
                // instance takes over); one of a deleted config is cancelled,
                // as a native snooze may have re-armed it under the same id.
                const isPendingOrOrphaned =
                  triggerAtMs > now ||
                  !activeIdPrefixes.has(previousId.slice(0, -'YYYY-MM-DD'.length));
                if (
                  isPendingOrOrphaned &&
                  !current.has(previousId) &&
                  !liveReminderIds.has(previousId)
                ) {
                  await this._reminderService.cancelReminder(
                    generateNotificationId(previousId),
                  );
                }
              }

              if (upcoming.length === 0) {
                this._scheduledRepeatReminderIds.clear();
                return;
              }

              const hasPermission = await this._reminderService.ensurePermissions();
              if (!hasPermission) {
                this._notifyPermissionIssue();
                return;
              }

              for (const occ of upcoming) {
                await this._reminderService.scheduleReminder({
                  notificationId: generateNotificationId(occ.taskId),
                  reminderId: occ.taskId,
                  relatedId: occ.taskId,
                  title: occ.title,
                  reminderType: 'TASK',
                  triggerAtMs: occ.triggerAtMs,
                });
              }

              this._scheduledRepeatReminderIds = current;

              Log.log('MobileEffects: scheduled repeat reminders', {
                count: upcoming.length,
              });
            } catch (error) {
              Log.err(error);
            } finally {
              saveArmed(
                LS.MOBILE_ARMED_REPEAT_REMINDER_IDS,
                this._scheduledRepeatReminderIds,
              );
            }
          }),
        ),
      {
        dispatch: false,
      },
    );

  /**
   * Schedule due-date notifications for tasks with dueDay but no remindAt.
   * Fires at the configured hour (default 9 AM).
   */
  scheduleDueDateNotifications$ =
    this._platformService.isNative &&
    createEffect(
      () =>
        this._afterDataLoaded$.pipe(
          switchMap(() =>
            combineLatest([
              this._store
                .select(selectUndoneTasksWithDueDayNoReminder)
                .pipe(this._onScheduleFieldChange(['id', 'dueDay', 'title'])),
              this._reminderCfg$,
              this._isSuperSyncActive$,
              this._onStartAndResume$,
            ]),
          ),
          tap(async ([tasks, reminderCfg, isSuperSyncActive]) => {
            try {
              // Opt-in: one notification per planned task fires at the same hour, which
              // rang phones once per Today task every morning (2026 survey #88).
              // The legacy `notifyOnDueDate` is deliberately not read: its old
              // default-on value is still stored on installs that never chose it.
              const isNotifyOnPlannedDay = reminderCfg?.isNotifyOnPlannedDay ?? false;
              const disableReminders = reminderCfg?.disableReminders ?? false;
              const dueDateHour = Math.floor(
                Math.max(0, Math.min(23, reminderCfg?.dueDateNotificationHour ?? 9)),
              );

              // If disabled (by master switch or per-category), cancel previously
              // scheduled due-date notifications and short-circuit.
              if (disableReminders || !isNotifyOnPlannedDay) {
                // The persisted tracked set misses alarms armed by builds that kept
                // it in-memory only (e.g. under the old default-on); native alarms
                // outlive the app, so those would still fire. Ids are
                // deterministic: cancel them once per run.
                if (!this._hasClearedStaleDueDateAlarms && tasks?.length) {
                  tasks.forEach((t) => this._scheduledDueDateIds.add(t.id));
                  this._hasClearedStaleDueDateAlarms = true;
                }
                for (const previousId of this._scheduledDueDateIds) {
                  const notificationId = generateNotificationId(previousId + '_dueday');
                  await this._reminderService.cancelReminder(notificationId);
                }
                this._scheduledDueDateIds.clear();
                return;
              }

              const currentDueDateIds = new Set((tasks || []).map((t) => t.id));

              // Cancel due-date notifications for tasks no longer in the list
              for (const previousId of this._scheduledDueDateIds) {
                if (!currentDueDateIds.has(previousId)) {
                  const notificationId = generateNotificationId(previousId + '_dueday');
                  await this._reminderService.cancelReminder(notificationId);
                }
              }

              if (!tasks || tasks.length === 0) {
                this._scheduledDueDateIds.clear();
                return;
              }

              const hasPermission = await this._reminderService.ensurePermissions();
              if (!hasPermission) {
                return;
              }

              const now = Date.now();
              // Android + SuperSync only: those alarms hit the server on firing,
              // iOS ones and those without SuperSync credentials don't.
              const offsetMs =
                isSuperSyncActive && this._platformService.isAndroid()
                  ? getDueDateNotificationOffsetMs()
                  : 0;
              for (const task of tasks) {
                // Build trigger time: dueDay at configured hour, local timezone
                const triggerDate = new Date(
                  task.dueDay + 'T' + String(dueDateHour).padStart(2, '0') + ':00:00',
                );
                const triggerAtMs = triggerDate.getTime() + offsetMs;

                // Skip if in the past
                if (triggerAtMs <= now) {
                  continue;
                }

                const id = generateNotificationId(task.id + '_dueday');
                await this._reminderService.scheduleReminder({
                  notificationId: id,
                  reminderId: task.id,
                  relatedId: task.id,
                  title: task.title,
                  reminderType: 'DUE_DATE',
                  triggerAtMs,
                });
              }

              this._scheduledDueDateIds = currentDueDateIds;

              Log.log('MobileEffects: scheduled due-date notifications', {
                count: tasks.length,
              });
            } catch (error) {
              Log.err(error);
            } finally {
              saveArmed(LS.MOBILE_ARMED_DUE_DATE_IDS, this._scheduledDueDateIds);
            }
          }),
        ),
      {
        dispatch: false,
      },
    );

  /**
   * Schedule explicit deadline reminders natively (iOS and Android).
   *
   * SYNC-SAFE: Same rationale as scheduleNotifications$ above — dispatch:false
   * (no store mutations), idempotent native scheduling, and we deliberately want
   * deadline reminders scheduled for synced tasks. Cancellations are driven by
   * the selector diff against `_scheduledDeadlineIds`.
   */
  scheduleDeadlineNotifications$ =
    this._platformService.isNative &&
    createEffect(
      () =>
        this._afterDataLoaded$.pipe(
          switchMap(() =>
            combineLatest([
              this._store
                .select(selectAllTasksWithDeadlineReminder)
                .pipe(this._onScheduleFieldChange(['id', 'deadlineRemindAt', 'title'])),
              this._reminderCfg$,
              this._onStartAndResume$,
            ]),
          ),
          tap(async ([tasks, reminderCfg]) => {
            // An older APK would report a deadline snooze/tap as a task one and
            // move the wrong reminder; it keeps the in-app deadline reminder.
            if (this._platformService.isAndroid() && !hasTypedReminderActions()) {
              return;
            }
            try {
              if (reminderCfg?.disableReminders) {
                for (const previousId of this._scheduledDeadlineIds.keys()) {
                  const notificationId = generateNotificationId(previousId + '_deadline');
                  await this._reminderService.cancelReminder(notificationId);
                }
                this._scheduledDeadlineIds.clear();
                return;
              }

              const currentDeadlineIds = new Set((tasks || []).map((t) => t.id));

              for (const previousId of this._scheduledDeadlineIds.keys()) {
                if (!currentDeadlineIds.has(previousId)) {
                  const notificationId = generateNotificationId(previousId + '_deadline');
                  await this._reminderService.cancelReminder(notificationId);
                }
              }

              if (!tasks || tasks.length === 0) {
                this._scheduledDeadlineIds.clear();
                return;
              }

              const hasPermission = await this._reminderService.ensurePermissions();
              if (!hasPermission) {
                return;
              }

              const now = Date.now();
              const scheduled = new Map<string, number>();
              for (const task of tasks) {
                if (!task.deadlineRemindAt || task.deadlineRemindAt <= now) {
                  // Only cancel an alarm that is still pending: on Android cancel
                  // also removes an already shown notification.
                  const scheduledAt = this._scheduledDeadlineIds.get(task.id);
                  if (scheduledAt !== undefined && scheduledAt > now) {
                    await this._reminderService.cancelReminder(
                      generateNotificationId(task.id + '_deadline'),
                    );
                  }
                  continue;
                }

                const id = generateNotificationId(task.id + '_deadline');
                await this._reminderService.scheduleReminder({
                  notificationId: id,
                  reminderId: task.id + '_deadline',
                  relatedId: task.id,
                  title: task.title,
                  reminderType: 'DEADLINE',
                  triggerAtMs: task.deadlineRemindAt,
                });
                scheduled.set(task.id, task.deadlineRemindAt);
              }

              this._scheduledDeadlineIds = scheduled;

              Log.log('MobileEffects: scheduled deadline reminders', {
                count: tasks.length,
              });
            } catch (error) {
              Log.err(error);
            } finally {
              saveArmed(LS.MOBILE_ARMED_DEADLINE_IDS, this._scheduledDeadlineIds);
            }
          }),
        ),
      {
        dispatch: false,
      },
    );

  /**
   * The task selectors return a new array on every store change, the 1 Hz
   * time-tracking tick included. On Android each scheduleReminder call re-arms
   * a native alarm and writes the alarm store to disk, so there an effect only
   * re-runs when a field it schedules from changes, or on resume
   * (_onStartAndResume$). iOS keeps re-asking on every change: its budget talks
   * to iOS only about what changed, and each pass refills the slots that fired
   * reminders left (ios-reminder-budget.ts).
   */
  private _onScheduleFieldChange(
    fields: readonly (keyof Task)[],
  ): MonoTypeOperatorFunction<Task[]> {
    return this._platformService.isAndroid()
      ? distinctUntilChanged(isSameTaskFields(fields))
      : identity;
  }

  private _notifyPermissionIssue(message?: string): void {
    if (this._hasShownNotificationWarning) {
      return;
    }
    this._hasShownNotificationWarning = true;
    // Fallback snackbar so the user gets feedback even when the native APIs throw.
    this._snackService.open({
      type: 'ERROR',
      msg: message || T.F.REMINDER.PERMISSION_MISSING,
    });
  }
}

import { IS_ANDROID_WEB_VIEW } from '../../util/is-android-web-view';
import { nanoid } from 'nanoid';
import { BehaviorSubject, merge, Observable, ReplaySubject, Subject } from 'rxjs';
import { mapTo } from 'rxjs/operators';
import { DroidLog } from '../../core/log';

/**
 * A notification tap from native. Deadline and due-day taps arrive as an object
 * (native pushes it as a JS object literal, the pull queue as JSON); task
 * reminder taps stay a plain task id so older bundles keep handling them.
 */
export type AndroidReminderTap = string | { taskId: string; reminderType?: string };

export interface AndroidReminderSnoozeEvent {
  taskId: string;
  newRemindAt: number;
  // absent in events queued by an APK that predates deadline notifications
  reminderType?: string;
}

/**
 * Whether the native shell reports deadline snooze/tap with their type.
 * Reads `window` lazily: online-only mode can run this bundle in an older APK.
 */
export const hasTypedReminderActions = (): boolean =>
  !!(
    window as { SUPAndroid?: { supportsTypedReminderActions?(): boolean } }
  ).SUPAndroid?.supportsTypedReminderActions?.();

/** Parses the pull-queue form of a tap (plain id or JSON object). */
export const parseReminderTapQueue = (raw: string): AndroidReminderTap =>
  raw.startsWith('{') ? (JSON.parse(raw) as AndroidReminderTap) : raw;

export interface AndroidInterface {
  getVersion?(): string;
  getTextZoom?(): number;

  // Launches the native Play In-App Review card (play flavor). No-op on fdroid.
  // The outcome is intentionally opaque (Play policy) — nothing is returned.
  requestReview?(): void;

  // Absent on APKs whose snooze/tap events don't carry the reminder type.
  supportsTypedReminderActions?(): boolean;

  // Legacy online mode only: hands over to the bundled offline app and
  // restarts into it. Absent on APKs that predate it (#8832).
  switchToOfflineMode?(): boolean;

  // Absent on APKs that predate it; call via util/haptic-feedback.ts.
  performHapticFeedback?(type: 'confirm' | 'threshold' | 'longPress'): void;

  showToast(s: string): void;

  // save
  saveToDbWrapped(key: string, value: string): Promise<void>;

  saveToDb(rId: string, key: string, value: string): void;

  saveToDbCallback(rId: string): void;

  // load
  loadFromDbWrapped(key: string): Promise<string | null>;

  loadFromDb(rId: string, key: string): void;

  loadFromDbCallback(rId: string, data: string): void;

  // remove
  removeFromDbWrapped(key: string): Promise<void>;

  removeFromDb(rId: string, key: string): void;

  removeFromDbCallback(rId: string): void;

  // clear db
  clearDbWrapped(): Promise<void>;

  clearDb(rId: string): void; // @deprecated
  clearDbCallback(rId: string): void;

  // Tells native the bundle has initialised (also after a reload).
  notifyFrontendReady?(): void;

  // Foreground service methods for background time tracking
  startTrackingService?(taskId: string, taskTitle: string, timeSpentMs: number): void;
  stopTrackingService?(): void;
  updateTrackingService?(timeSpentMs: number): void;
  getTrackingElapsed?(): string;
  // Native notifies when the tracked task exceeds it, also while the WebView
  // is paused (#11896). timeEstimateMs <= 0 clears it. Strings arrive
  // pre-translated. Absent on APKs that predate it.
  setTrackingTimeEstimate?(
    taskId: string,
    timeEstimateMs: number,
    title: string,
    body: string,
  ): void;
  openAppNotificationSettings?(): void;

  // Silent notification mirroring tracking on ANOTHER device (SuperSync
  // tracking presence). Strings arrive pre-translated; same id updates in
  // place. Self-destructs natively when updates stop (dead WS honesty).
  updateRemoteTrackingNotification?(
    title: string,
    text: string,
    showStopAction: boolean,
  ): void;
  cancelRemoteTrackingNotification?(): void;

  // Foreground service methods for focus mode timer
  startFocusModeService?(
    title: string,
    durationMs: number,
    remainingMs: number,
    isBreak: boolean,
    isPaused: boolean,
    taskTitle: string | null,
  ): void;
  stopFocusModeService?(): void;
  updateFocusModeService?(
    title: string,
    remainingMs: number,
    isPaused: boolean,
    isBreak: boolean,
    taskTitle: string | null,
  ): void;
  // Read back the live focus session for cold-start/resume recovery (#7855).
  // Returns a JSON string, or 'null' when no focus session is running.
  getFocusModeElapsed?(): string;
  // Device-local task clock owned by the Focus foreground service. Null freezes
  // the last task so a paused session can still recover its task association.
  updateFocusTask?(taskId: string | null, timeSpentMs: number, isTracking: boolean): void;
  adjustFocusTaskTime?(taskId: string, timeSpentDeltaMs: number): void;

  // Texts of reminder notifications in the app language, as JSON; native keeps
  // them for when the WebView is gone. Optional: older APKs stay English.
  setReminderNotificationTexts?(json: string): void;
  // Native reminder scheduling (snooze handled entirely in background)
  scheduleNativeReminder?(
    notificationId: number,
    reminderId: string,
    relatedId: string,
    title: string,
    reminderType: string,
    triggerAtMs: number,
    useAlarmStyle: boolean,
    isOngoing: boolean,
  ): void;
  cancelNativeReminder?(notificationId: number): void;

  // Reminder tap queue - get task ID from notification tap (cold start)
  getReminderTapQueue?(): string | null;

  // Older online-mode APKs only have the destructive getter.
  getReminderDoneQueue?(): string | null;
  // Peek at pending reminder actions. Remove a tap only after the task is saved.
  peekReminderDoneQueue?(): string | null;
  acknowledgeReminderDone?(id: string): boolean;

  // Tracking / focus-mode / remote-tracking notification actions, applied
  // natively at tap time and queued for the store (#10683). See
  // android-notification-action.service.ts for the formats. All clear on read.
  getTrackingActionQueue?(): string | null;
  getFocusActionQueue?(): string | null;
  getRemoteTrackingStopQueue?(): string | null;

  // Native capture inbox (CaptureInbox.kt). Non-destructive reads of a JSON
  // array, or null if the inbox could not be read. Title-only captures left by
  // the removed startup quick-add overlay of an older app version:
  getPendingCaptures?(): string | null;
  // Shares from ShareReceiverActivity, as v1 capture payloads with an `id`:
  getPendingShares?(): string | null;
  // Delete one capture after its task is persisted. Returns false on failure.
  acknowledgeCapture?(id: string): boolean;

  // Widget done queue - pending done-state changes from the home screen widget
  // as a JSON object string `{taskId: targetIsDone}`. Read with peek, then ack
  // that read once its ops are written; native keeps the taps until then.
  peekWidgetDoneQueue?(): string | null;
  ackWidgetDoneQueue?(ackedJson: string): void;
  // Get-and-clear read of the same queue, for a native shell without peek/ack
  // (legacy online-mode installs load this web app into an older APK).
  getWidgetDoneQueue?(): string | null;

  // List key (project id, or `tag:<id>`) of the most recent project/tag widget
  // tap (header or row); see getWidgetListRoute
  getWidgetProjectToOpen?(): string | null;

  // Re-render the home screen widget from the current widget_data snapshot
  updateWidget?(): void;

  // added here only
  // ReplaySubject so cold-start onResume emissions arriving before the JS
  // subscriber attaches are still delivered (relevant for tracking recovery
  // after the WebView was killed in the background — issue #7390). The native
  // call is dropped if it runs before this bundle assigns the subject, so
  // startup work must not rely on it; use startWith().
  onResume$: ReplaySubject<void>;
  onPause$: Subject<void>;
  isInBackground$: Observable<boolean>;
  isKeyboardShown$: Subject<boolean>;

  // Notification action callbacks
  onPauseTracking$: Subject<void>;
  onMarkTaskDone$: Subject<void>;
  onRemoteTrackingStop$: Subject<void>;

  // Focus mode notification action callbacks
  onFocusPause$: Subject<void>;
  onFocusResume$: Subject<void>;
  onFocusSkip$: Subject<void>;
  onFocusComplete$: Subject<void>;

  // Focus mode timer completion (native service detected timer reached 0)
  onFocusModeTimerComplete$: Subject<boolean>; // boolean indicates isBreak
  onForegroundServiceStartFailed$: ReplaySubject<ForegroundServiceStartFailure>;

  // Reminder notification action callbacks
  onReminderTap$: ReplaySubject<AndroidReminderTap>;
  onReminderDone$: ReplaySubject<string>; // emits taskId
  onReminderDoneDrainRequest$: Subject<string | undefined>;
  getActiveReminderDoneRequest?(): string | null;
  reminderDoneStorageReady?(request: string): void;
  setReminderWritesFlushed?(flushed: boolean): boolean;
  finishReminderDoneDrain?(request: string): void;
  onReminderSnooze$: ReplaySubject<AndroidReminderSnoozeEvent>;
  getReminderSnoozeQueue?(): string | null;

  // Contentless "drain now" signal after a widget done-checkbox tap while the app
  // is alive; the queued IDs are always pulled via peekWidgetDoneQueue() (startup
  // and resume drains are triggered by the effect itself and onResume$)
  onWidgetDoneDrainRequest$: Subject<void>;

  // Contentless "drain now" signal after a tracking/focus/remote-stop notification
  // tap while the activity is alive; the actions are pulled via the queue getters
  onNotificationActionDrainRequest$: Subject<void>;

  // Contentless native signal after a project-widget tap. Angular pulls the
  // project ID from the native queue so cold and warm starts share one path.
  onWidgetProjectOpenDrainRequest$: Subject<void>;
  onWidgetProjectOpen$: ReplaySubject<string>;

  // Background sync credential bridge (for WorkManager-based reminder cancellation)
  setSuperSyncCredentials?(baseUrl: string, accessToken: string): void;
  clearSuperSyncCredentials?(): void;
  // Mirrors the E2EE password so the background worker can decrypt op payloads;
  // '' clears it. Optional: older APKs don't have it.
  setSuperSyncEncryptionPassword?(password: string): void;
  // WebDAV/Nextcloud variant: native GETs the sync file and drops any SuperSync
  // credentials. The password goes via setSuperSyncEncryptionPassword (one
  // shared slot). Optional: older APKs don't have it.
  setFileSyncCredentials?(
    fileUrl: string,
    authorization: string,
    isEncryptionExpected: boolean,
  ): void;
  clearFileSyncCredentials?(): void;
  // Mirrors the SuperSync capture public key (base64 SPKI) so shares upload
  // sealed while the app is closed; '' clears it. Optional: older APKs.
  setCapturePublicKey?(publicKeySpki: string): void;
  // Mirrors the reminder settings the background worker must honor when it
  // schedules alarms from synced ops. Optional: older APKs don't have it.
  setBackgroundReminderSettings?(isDisabled: boolean, useAlarmStyle: boolean): void;
  // Start-of-next-day offset in ms, so a background repeat reminder uses the
  // same clock shift as the open app. Optional: older APKs don't have it.
  setStartOfNextDayDiffMs?(diffMs: number): void;
  // Repeat configs' schedule fields as JSON (getRepeatCfgSnapshotForNative),
  // replacing the background worker's cache. Optional: older APKs.
  setRepeatCfgSnapshot?(json: string): void;
}

export type ForegroundServiceStartFailure = {
  service: 'tracking' | 'focusMode';
  reason: 'startNotAllowed' | 'promotionFailed';
};

// setInterval(() => {
//   androidInterface.updatePermanentNotification?.(new Date().toString(), '', -1);
// }, 7000);

export const androidInterface: AndroidInterface = (window as any).SUPAndroid;

if (IS_ANDROID_WEB_VIEW) {
  if (!androidInterface) {
    throw new Error('Cannot initialize androidInterface');
  }

  androidInterface.onResume$ = new ReplaySubject(1);
  androidInterface.onPause$ = new Subject();
  androidInterface.onPauseTracking$ = new Subject();
  androidInterface.onMarkTaskDone$ = new Subject();
  androidInterface.onRemoteTrackingStop$ = new Subject();
  androidInterface.onFocusPause$ = new Subject();
  androidInterface.onFocusResume$ = new Subject();
  androidInterface.onFocusSkip$ = new Subject();
  androidInterface.onFocusComplete$ = new Subject();
  androidInterface.onFocusModeTimerComplete$ = new Subject();
  androidInterface.onForegroundServiceStartFailed$ = new ReplaySubject(3);
  androidInterface.onReminderTap$ = new ReplaySubject(5);
  androidInterface.onReminderDone$ = new ReplaySubject(20);
  androidInterface.onReminderDoneDrainRequest$ = new ReplaySubject(1);
  androidInterface.onReminderSnooze$ = new ReplaySubject(20);
  androidInterface.onWidgetDoneDrainRequest$ = new Subject();
  androidInterface.onNotificationActionDrainRequest$ = new Subject();
  androidInterface.onWidgetProjectOpenDrainRequest$ = new Subject();
  androidInterface.onWidgetProjectOpen$ = new ReplaySubject(1);
  androidInterface.isKeyboardShown$ = new BehaviorSubject(false);

  androidInterface.isInBackground$ = merge(
    androidInterface.onResume$.pipe(mapTo(false)),
    androidInterface.onPause$.pipe(mapTo(true)),
  );

  const requestMap: {
    [key: string]: {
      resolve: (returnVal?: any) => void;
      reject: (error?: any) => void;
    };
  } = {};

  const getRequestMapPromise = (rId: string): Promise<any> => {
    return new Promise((resolve, reject) => {
      requestMap[rId] = { resolve, reject };
    });
  };

  androidInterface.saveToDbCallback = (rId: string) => {
    requestMap[rId].resolve();
    delete requestMap[rId];
  };

  androidInterface.saveToDbWrapped = (key: string, value: string): Promise<void> => {
    const rId = nanoid();
    androidInterface.saveToDb(rId, key, value);
    return getRequestMapPromise(rId);
  };

  androidInterface.loadFromDbCallback = (rId: string, k: string, result?: string) => {
    requestMap[rId].resolve(result || null);
    delete requestMap[rId];
  };
  androidInterface.loadFromDbWrapped = (key: string): Promise<string | null> => {
    const rId = nanoid();
    androidInterface.loadFromDb(rId, key);
    return getRequestMapPromise(rId);
  };

  androidInterface.removeFromDbWrapped = (key: string): Promise<void> => {
    const rId = nanoid();
    androidInterface.removeFromDb(rId, key);
    return getRequestMapPromise(rId);
  };
  androidInterface.removeFromDbCallback = (rId: string) => {
    requestMap[rId].resolve();
    delete requestMap[rId];
  };

  androidInterface.clearDbWrapped = (): Promise<void> => {
    const rId = nanoid();
    androidInterface.clearDb?.(rId);
    return getRequestMapPromise(rId);
  };
  androidInterface.clearDbCallback = (rId: string) => {
    requestMap[rId].resolve();
    delete requestMap[rId];
  };

  // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
  DroidLog.log('Android Web View interfaces initialized', androidInterface);

  // Native stores each tap for a cold start and also pushes it to a running app.
  // Drop the stored copy as soon as a tap arrives either way, so neither the
  // resume drain nor the next cold start delivers the same tap again.
  androidInterface.onReminderTap$.subscribe(() => {
    try {
      androidInterface.getReminderTapQueue?.();
    } catch (e) {
      DroidLog.err('Failed to clear reminder tap queue', e);
    }
  });

  // Pull-based: retrieve queued tap task ID from notification tap (cold start)
  try {
    const tapTaskId = androidInterface.getReminderTapQueue?.();
    if (tapTaskId) {
      DroidLog.log('Pulled reminder tap queue from SharedPreferences', tapTaskId);
      androidInterface.onReminderTap$.next(parseReminderTapQueue(tapTaskId));
    }
  } catch (e) {
    DroidLog.err('Failed to parse reminder tap queue', e);
  }

  // Pull-based: retrieve the project a project-widget tap asked to open (cold start).
  try {
    const projectId = androidInterface.getWidgetProjectToOpen?.();
    if (projectId) {
      DroidLog.log('Pulled project-widget open queue from SharedPreferences');
      androidInterface.onWidgetProjectOpen$.next(projectId);
    }
  } catch (e) {
    DroidLog.err('Failed to process project-widget open queue', e);
  }

  // Older APKs still use the task ID queue. The current queue drains after hydration.
  try {
    const doneQueue = androidInterface.peekReminderDoneQueue
      ? null
      : androidInterface.getReminderDoneQueue?.();
    if (doneQueue) {
      const taskIds: string[] = JSON.parse(doneQueue);
      DroidLog.log('Pulled reminder done queue from SharedPreferences', taskIds);
      for (const id of taskIds) {
        androidInterface.onReminderDone$.next(id);
      }
    }
  } catch (e) {
    DroidLog.err('Failed to parse reminder done queue', e);
  }

  // Pull-based: retrieve queued snooze events from notification actions
  try {
    const snoozeQueue = androidInterface.getReminderSnoozeQueue?.();
    if (snoozeQueue) {
      const events: AndroidReminderSnoozeEvent[] = JSON.parse(snoozeQueue);
      // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
      DroidLog.log('Pulled reminder snooze queue from SharedPreferences', events);
      for (const event of events) {
        androidInterface.onReminderSnooze$.next(event);
      }
    }
  } catch (e) {
    DroidLog.err('Failed to parse reminder snooze queue', e);
  }

  androidInterface.notifyFrontendReady?.();
}

import { inject, Injectable } from '@angular/core';
import { PermissionState } from '@capacitor/core';
import {
  ActionPerformed,
  LocalNotifications,
  ScheduleOptions,
} from '@capacitor/local-notifications';
import { Log } from '../log';
import { CapacitorPlatformService } from './capacitor-platform.service';
import { Subject, Subscription } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import { T } from '../../t.const';

/**
 * Notification action IDs for reminder notifications
 */
export const NOTIFICATION_ACTION = {
  SNOOZE_10M: 'snooze_10m',
  SNOOZE_1H: 'snooze_1h',
  DONE: 'done',
} as const;

/**
 * Action type ID for reminder notifications with action buttons
 */
export const REMINDER_ACTION_TYPE_ID = 'reminder-actions';

export interface ScheduleNotificationOptions {
  id: number;
  title: string;
  body: string;
  /**
   * When to show the notification. If not provided, shows immediately.
   */
  scheduleAt?: Date;
  /**
   * Extra data to attach to the notification
   */
  extra?: Record<string, unknown>;
  /**
   * Whether to allow notification when device is idle (Android)
   */
  allowWhileIdle?: boolean;
  /**
   * Action type ID for notification actions (iOS)
   */
  actionTypeId?: string;
  /**
   * Sound to play. Use 'default' for the system notification sound, or `null`
   * for a silent notification (iOS plays nothing without a sound).
   *
   * @default 'default'
   */
  sound?: string | null;
  /**
   * iOS: `false` keeps the notification from being presented while the app is
   * in the foreground. Unset leaves the platform default (presented).
   */
  isShownInForeground?: boolean;
}

export interface NotificationActionEvent {
  actionId: string;
  notificationId: number;
  extra?: Record<string, unknown>;
}

/**
 * Service for managing local notifications via Capacitor.
 *
 * This service provides a unified interface for scheduling and canceling
 * local notifications on iOS and Android.
 */
@Injectable({
  providedIn: 'root',
})
export class CapacitorNotificationService {
  private _platformService = inject(CapacitorPlatformService);
  private readonly _translateService = inject(TranslateService);
  private _actionsRegistered = false;
  private _langChangeSub?: Subscription;

  /**
   * Subject that emits when a notification action is performed
   */
  readonly action$ = new Subject<NotificationActionEvent>();

  /**
   * Check if notifications are available on this platform
   */
  get isAvailable(): boolean {
    return this._platformService.capabilities.scheduledNotifications;
  }

  /**
   * Register action types for reminder notifications (iOS).
   * Call this once during app initialization.
   */
  async registerReminderActions(): Promise<void> {
    if (!this.isAvailable || this._actionsRegistered) {
      return;
    }

    try {
      // This runs before the settings are loaded, so the first registration has
      // no translations yet; every registration replaces the previous one.
      this._langChangeSub ??= this._translateService.onLangChange.subscribe(() => {
        this._registerActionTypes().catch((error) =>
          Log.err('CapacitorNotificationService: Failed to translate actions', error),
        );
      });
      await this._registerActionTypes();

      // Listen for action events
      await LocalNotifications.addListener(
        'localNotificationActionPerformed',
        (event: ActionPerformed) => {
          Log.log('CapacitorNotificationService: Action performed', {
            actionId: event.actionId,
            notificationId: event.notification.id,
          });

          this.action$.next({
            actionId: event.actionId,
            notificationId: event.notification.id,
            extra: event.notification.extra,
          });
        },
      );

      this._actionsRegistered = true;
      Log.log('CapacitorNotificationService: Reminder actions registered');
    } catch (error) {
      Log.err('CapacitorNotificationService: Failed to register actions', error);
    }
  }

  /** Registers the Done, Snooze 10m and Snooze 1h buttons in the current language. */
  private async _registerActionTypes(): Promise<void> {
    await LocalNotifications.registerActionTypes({
      types: [
        {
          id: REMINDER_ACTION_TYPE_ID,
          actions: [
            {
              id: NOTIFICATION_ACTION.DONE,
              title: this._translateService.instant(T.F.BOARDS.DEFAULT.DONE),
              destructive: true,
            },
            {
              id: NOTIFICATION_ACTION.SNOOZE_10M,
              title: this._translateService.instant(T.F.TASK.D_REMINDER_VIEW.SNOOZE_FOR, {
                m: 10,
              }),
            },
            {
              id: NOTIFICATION_ACTION.SNOOZE_1H,
              title: this._translateService.instant(T.F.TASK.D_REMINDER_VIEW.SNOOZE_FOR, {
                m: 60,
              }),
            },
          ],
        },
      ],
    });
  }

  /**
   * Request notification permissions from the user
   */
  async requestPermissions(): Promise<boolean> {
    if (!this.isAvailable) {
      return false;
    }

    try {
      const result = await LocalNotifications.requestPermissions();
      return result.display === 'granted';
    } catch (error) {
      Log.err('CapacitorNotificationService: Failed to request permissions', error);
      return false;
    }
  }

  /**
   * Read the current notification permission state WITHOUT prompting.
   *
   * Distinguishes 'denied' (user explicitly said no — they must re-enable in OS
   * settings) from 'prompt' / 'prompt-with-rationale' (never asked yet — stay
   * silent and let the lazy request on first real schedule surface the OS
   * dialog). Returns 'denied' when notifications are unavailable here or the
   * check throws.
   */
  async getPermissionState(): Promise<PermissionState> {
    if (!this.isAvailable) {
      return 'denied';
    }

    try {
      const result = await LocalNotifications.checkPermissions();
      return result.display;
    } catch (error) {
      Log.err('CapacitorNotificationService: Failed to read permission state', error);
      return 'denied';
    }
  }

  /**
   * Check current notification permission status
   */
  async checkPermissions(): Promise<boolean> {
    return (await this.getPermissionState()) === 'granted';
  }

  /**
   * Ensure permissions are granted, requesting if necessary
   */
  async ensurePermissions(): Promise<boolean> {
    const hasPermission = await this.checkPermissions();
    if (hasPermission) {
      return true;
    }
    return this.requestPermissions();
  }

  /**
   * Schedule a local notification
   */
  async schedule(options: ScheduleNotificationOptions): Promise<boolean> {
    if (!this.isAvailable) {
      Log.warn(
        'CapacitorNotificationService: Notifications not available on this platform',
      );
      return false;
    }

    const hasPermission = await this.ensurePermissions();
    if (!hasPermission) {
      Log.warn('CapacitorNotificationService: Notification permission not granted');
      return false;
    }

    try {
      const scheduleOptions: ScheduleOptions = {
        notifications: [
          {
            id: options.id,
            title: options.title,
            body: options.body,
            extra: options.extra,
            // Default to system sound — without this, iOS notifications are silent
            sound: options.sound === null ? undefined : (options.sound ?? 'default'),
            foreground: options.isShownInForeground,
            // Include action type for iOS notification actions
            actionTypeId: options.actionTypeId,
            schedule: options.scheduleAt
              ? {
                  at: options.scheduleAt,
                  allowWhileIdle: options.allowWhileIdle ?? true,
                }
              : {
                  // Schedule for 1 second from now for immediate notifications
                  at: new Date(Date.now() + 1000),
                  allowWhileIdle: options.allowWhileIdle ?? true,
                },
          },
        ],
      };

      await LocalNotifications.schedule(scheduleOptions);

      Log.log('CapacitorNotificationService: Notification scheduled', {
        id: options.id,
        title: options.title,
        scheduleAt: options.scheduleAt,
      });

      return true;
    } catch (error) {
      Log.err('CapacitorNotificationService: Failed to schedule notification', error);
      return false;
    }
  }

  /**
   * Cancel a scheduled notification by ID
   */
  async cancel(notificationId: number): Promise<boolean> {
    if (!this.isAvailable) {
      return false;
    }

    try {
      await LocalNotifications.cancel({
        notifications: [{ id: notificationId }],
      });

      Log.log('CapacitorNotificationService: Notification cancelled', {
        id: notificationId,
      });

      return true;
    } catch (error) {
      Log.err('CapacitorNotificationService: Failed to cancel notification', error);
      return false;
    }
  }

  /**
   * Cancel multiple scheduled notifications
   */
  async cancelMultiple(notificationIds: number[]): Promise<boolean> {
    if (!this.isAvailable || notificationIds.length === 0) {
      return false;
    }

    try {
      await LocalNotifications.cancel({
        notifications: notificationIds.map((id) => ({ id })),
      });

      Log.log('CapacitorNotificationService: Notifications cancelled', {
        ids: notificationIds,
      });

      return true;
    } catch (error) {
      Log.err('CapacitorNotificationService: Failed to cancel notifications', error);
      return false;
    }
  }

  /**
   * Get all pending notifications
   */
  async getPending(): Promise<{ id: number }[]> {
    if (!this.isAvailable) {
      return [];
    }

    try {
      const result = await LocalNotifications.getPending();
      return result.notifications;
    } catch (error) {
      Log.err('CapacitorNotificationService: Failed to get pending notifications', error);
      return [];
    }
  }

  /**
   * Register a listener for notification actions
   */
  async addActionListener(
    callback: (notification: { id: number; extra?: Record<string, unknown> }) => void,
  ): Promise<void> {
    if (!this.isAvailable) {
      return;
    }

    await LocalNotifications.addListener('localNotificationActionPerformed', (event) => {
      callback({
        id: event.notification.id,
        extra: event.notification.extra,
      });
    });
  }

  /**
   * Remove all notification listeners
   */
  async removeAllListeners(): Promise<void> {
    if (!this.isAvailable) {
      return;
    }

    await LocalNotifications.removeAllListeners();
  }
}

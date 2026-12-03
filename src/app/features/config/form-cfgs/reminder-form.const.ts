import { ConfigFormSection, ReminderConfig } from '../global-config.model';
import { TASK_REMINDER_OPTIONS_WITHOUT_LONG_LEAD } from '../../planner/dialog-schedule-task/task-reminder-options.const';
import { T } from '../../../t.const';
import { IS_ANDROID_WEB_VIEW } from '../../../util/is-android-web-view';
import { IS_NATIVE_PLATFORM } from '../../../util/is-native-platform';
import { IS_ELECTRON } from '../../../app.constants';

export const REMINDER_FORM_CFG: ConfigFormSection<ReminderConfig> = {
  title: T.GCF.REMINDER.TITLE,
  help: T.GCF.REMINDER.HELP,
  key: 'reminder',
  items: [
    {
      key: 'isCountdownBannerEnabled',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.REMINDER.IS_COUNTDOWN_BANNER_ENABLED,
      },
    },
    {
      key: 'countdownDuration',
      type: 'duration',
      hideExpression: (m, v, field) => !field?.model.isCountdownBannerEnabled,
      templateOptions: {
        required: true,
        label: T.GCF.REMINDER.COUNTDOWN_DURATION,
        description: T.G.DURATION_DESCRIPTION,
      },
    },
    {
      key: 'defaultTaskRemindOption',
      type: 'select',
      templateOptions: {
        required: true,
        label: T.GCF.REMINDER.DEFAULT_TASK_REMIND_OPTION,
        options: TASK_REMINDER_OPTIONS_WITHOUT_LONG_LEAD,
      },
    },
    {
      key: 'disableReminders',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.REMINDER.DISABLE_REMINDERS,
      },
    },
    {
      key: 'isFocusWindow',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.REMINDER.IS_FOCUS_WINDOW,
      },
    },
    ...(IS_ANDROID_WEB_VIEW || IS_ELECTRON
      ? [
          {
            key: 'useAlarmStyleReminders' as const,
            type: 'checkbox',
            templateOptions: {
              label: T.GCF.REMINDER.USE_ALARM_STYLE_REMINDERS,
              description: T.GCF.REMINDER.USE_ALARM_STYLE_REMINDERS_DESCRIPTION,
            },
          },
        ]
      : []),
    ...(IS_ANDROID_WEB_VIEW
      ? [
          {
            key: 'isTasksNotificationEnabled' as const,
            type: 'checkbox',
            templateOptions: {
              label: T.GCF.REMINDER.TASKS_NOTIFICATION,
              description: T.GCF.REMINDER.TASKS_NOTIFICATION_DESCRIPTION,
            },
          },
        ]
      : []),
    ...(IS_NATIVE_PLATFORM
      ? [
          {
            key: 'isNotifyOnPlannedDay' as const,
            type: 'checkbox',
            templateOptions: {
              label: T.GCF.REMINDER.NOTIFY_ON_DUE_DATE,
            },
          },
          {
            key: 'dueDateNotificationHour' as const,
            type: 'input',
            hideExpression: (m: ReminderConfig) => !m.isNotifyOnPlannedDay,
            templateOptions: {
              type: 'number',
              label: T.GCF.REMINDER.DUE_DATE_NOTIFICATION_HOUR,
              min: 0,
              max: 23,
              required: true,
            },
          },
        ]
      : []),
  ],
};

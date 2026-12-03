import { TranslateService } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { RepeatQuickSetting } from '../task-repeat-cfg.model';

const ORDINAL_KEYS = [
  T.F.TASK_REPEAT.F.ORD_FIRST_NTH,
  T.F.TASK_REPEAT.F.ORD_SECOND_NTH,
  T.F.TASK_REPEAT.F.ORD_THIRD_NTH,
  T.F.TASK_REPEAT.F.ORD_FOURTH_NTH,
];

// One icon per cadence, so the presets can be told apart at a glance. The
// monthly variants share one; their labels tell them apart.
export const REPEAT_QUICK_SETTING_ICON: Record<RepeatQuickSetting, string> = {
  DAILY: 'today',
  MONDAY_TO_FRIDAY: 'work',
  WEEKLY_CURRENT_WEEKDAY: 'calendar_view_week',
  MONTHLY_CURRENT_DATE: 'calendar_month',
  MONTHLY_FIRST_DAY: 'calendar_month',
  MONTHLY_LAST_DAY: 'calendar_month',
  MONTHLY_NTH_WEEKDAY: 'calendar_month',
  YEARLY_CURRENT_DATE: 'cake',
  CUSTOM: 'tune',
};

export const buildRepeatQuickSettingOptions = (
  refDate: Date,
  locale: string,
  translateService: TranslateService,
  // Locale for the spelled-out weekday name — pass DateTimeFormatService.textLocale().
  // Required (no default) so a new caller has to make the choice consciously:
  // under the ISO 8601 option `locale` is the `sv` sentinel, and silently reusing
  // it here renders the weekday in Swedish (#8987). Numeric day/month below keep
  // `locale` so ISO day-first ordering is preserved.
  weekdayLocale: string,
): { value: RepeatQuickSetting; label: string; icon: string }[] => {
  // Guard against an invalid Date slipping through (e.g. a non-DB date string).
  // An invalid date makes the weekOfMonth math NaN, so ORDINAL_KEYS[NaN-1] is
  // undefined and translate's `instant(undefined)` throws, crashing the whole
  // dialog (#7945). Fall back to "today" so options still render.
  const safeRefDate = isNaN(refDate.getTime()) ? new Date() : refDate;
  const refWeekdayStr = safeRefDate.toLocaleDateString(weekdayLocale, {
    weekday: 'long',
  });
  // Repeat rules use Gregorian dates, even when the locale defaults to another calendar.
  const refDayStr = safeRefDate.toLocaleDateString(locale, {
    day: 'numeric',
    calendar: 'gregory',
  });
  const refDayAndMonthStr = safeRefDate.toLocaleDateString(locale, {
    day: 'numeric',
    month: 'numeric',
    calendar: 'gregory',
  });
  // 1-based occurrence of refDate's weekday within its month, capped to 4.
  const weekOfMonth = Math.min(Math.floor((safeRefDate.getDate() - 1) / 7) + 1, 4);
  const ordinalStr = translateService.instant(ORDINAL_KEYS[weekOfMonth - 1]);

  const options: { value: RepeatQuickSetting; label: string }[] = [
    {
      value: 'DAILY',
      label: translateService.instant(T.F.TASK_REPEAT.F.Q_DAILY),
    },
    {
      value: 'MONDAY_TO_FRIDAY',
      label: translateService.instant(T.F.TASK_REPEAT.F.Q_MONDAY_TO_FRIDAY),
    },
    {
      value: 'WEEKLY_CURRENT_WEEKDAY',
      label: translateService.instant(T.F.TASK_REPEAT.F.Q_WEEKLY_CURRENT_WEEKDAY, {
        weekdayStr: refWeekdayStr,
      }),
    },
    {
      value: 'MONTHLY_CURRENT_DATE',
      label: translateService.instant(T.F.TASK_REPEAT.F.Q_MONTHLY_CURRENT_DATE, {
        dateDayStr: refDayStr,
      }),
    },
    {
      value: 'MONTHLY_FIRST_DAY',
      label: translateService.instant(T.F.TASK_REPEAT.F.Q_MONTHLY_FIRST_DAY),
    },
    {
      value: 'MONTHLY_LAST_DAY',
      label: translateService.instant(T.F.TASK_REPEAT.F.Q_MONTHLY_LAST_DAY),
    },
    {
      value: 'MONTHLY_NTH_WEEKDAY',
      label: translateService.instant(T.F.TASK_REPEAT.F.Q_MONTHLY_NTH_WEEKDAY, {
        ordinalStr,
        weekdayStr: refWeekdayStr,
      }),
    },
    {
      value: 'YEARLY_CURRENT_DATE',
      label: translateService.instant(T.F.TASK_REPEAT.F.Q_YEARLY_CURRENT_DATE, {
        dayAndMonthStr: refDayAndMonthStr,
      }),
    },
    {
      value: 'CUSTOM',
      label: translateService.instant(T.F.TASK_REPEAT.F.Q_CUSTOM),
    },
  ];
  return options.map((o) => ({ ...o, icon: REPEAT_QUICK_SETTING_ICON[o.value] }));
};

import {
  TASK_REPEAT_WEEKDAY_MAP,
  TaskRepeatCfg,
} from '../../task-repeat-cfg/task-repeat-cfg.model';
import { T } from '../../../t.const';
import { getDateTimeFromClockString } from '../../../util/get-date-time-from-clock-string';
import { isValidSplitTime } from '../../../util/is-valid-split-time';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { getWeekdaysMin } from '../../../util/get-weekdays-min';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { getEffectiveRepeatStartDate } from '../../task-repeat-cfg/store/get-effective-repeat-start-date.util';
import { TranslateService } from '@ngx-translate/core';
import { hasNthWeekdayAnchor } from '../../task-repeat-cfg/store/get-nth-weekday-of-month.util';
import {
  getRepeatStartTimeForWeekday,
  hasDifferentRepeatTimesByWeekday,
} from '../../task-repeat-cfg/store/get-repeat-due-with-time.util';

export const getTaskRepeatInfoText = (
  repeatCfg: TaskRepeatCfg,
  locale: string | undefined,
  dateTimeFormatService: DateTimeFormatService | undefined,
  translateService: TranslateService,
): [string, { [key: string]: string | number }] => {
  const [key, params] = getOpenEndedRepeatInfoText(
    repeatCfg,
    locale,
    dateTimeFormatService,
    translateService,
  );
  if (!repeatCfg.repeatUntilDay) {
    return [key, params];
  }
  // An end date must not read as an open-ended repeat (#10091).
  const untilDate = dateStrToUtcDate(repeatCfg.repeatUntilDay);
  const untilStr = dateTimeFormatService
    ? dateTimeFormatService.formatDate(untilDate)
    : untilDate.toLocaleDateString(locale);
  return [
    T.F.TASK_REPEAT.ADD_INFO_PANEL.UNTIL,
    { repeatStr: translateService.instant(key, params), untilStr },
  ];
};

// "N weeks after I complete it" is stored as 7N days (toStoredRepeatCfg in the
// repeat dialog), so whole weeks read as weeks again.
const AFTER_COMPLETION_KEYS = {
  DAY: [
    T.F.TASK_REPEAT.ADD_INFO_PANEL.AFTER_COMPLETION_DAY,
    T.F.TASK_REPEAT.ADD_INFO_PANEL.AFTER_COMPLETION_X_DAYS,
  ],
  WEEK: [
    T.F.TASK_REPEAT.ADD_INFO_PANEL.AFTER_COMPLETION_WEEK,
    T.F.TASK_REPEAT.ADD_INFO_PANEL.AFTER_COMPLETION_X_WEEKS,
  ],
  MONTH: [
    T.F.TASK_REPEAT.ADD_INFO_PANEL.AFTER_COMPLETION_MONTH,
    T.F.TASK_REPEAT.ADD_INFO_PANEL.AFTER_COMPLETION_X_MONTHS,
  ],
  YEAR: [
    T.F.TASK_REPEAT.ADD_INFO_PANEL.AFTER_COMPLETION_YEAR,
    T.F.TASK_REPEAT.ADD_INFO_PANEL.AFTER_COMPLETION_X_YEARS,
  ],
} as const;

const getAfterCompletionInfoText = (
  repeatCfg: TaskRepeatCfg,
): [string, { [key: string]: string | number }] => {
  const isWholeWeeks =
    repeatCfg.repeatCycle === 'DAILY' && repeatCfg.repeatEvery % 7 === 0;
  const unit = isWholeWeeks
    ? 'WEEK'
    : repeatCfg.repeatCycle === 'DAILY'
      ? 'DAY'
      : repeatCfg.repeatCycle === 'WEEKLY'
        ? 'WEEK'
        : repeatCfg.repeatCycle === 'MONTHLY'
          ? 'MONTH'
          : 'YEAR';
  const x = isWholeWeeks ? repeatCfg.repeatEvery / 7 : repeatCfg.repeatEvery;
  const [oneKey, xKey] = AFTER_COMPLETION_KEYS[unit];
  return [x === 1 ? oneKey : xKey, { x }];
};

const getOpenEndedRepeatInfoText = (
  repeatCfg: TaskRepeatCfg,
  locale: string | undefined,
  dateTimeFormatService: DateTimeFormatService | undefined,
  translateService: TranslateService,
): [string, { [key: string]: string | number }] => {
  // Spelled-out weekday names follow the UI language under the ISO 8601 option
  // (the `sv` sentinel would otherwise leak Swedish, e.g. "mån"); numeric day/
  // month below stay on `locale` so ISO day-first ordering is kept. #8987 f/u.
  const weekdayLocale = dateTimeFormatService?.textLocale() ?? locale;
  const hasDifferentTimes = hasDifferentRepeatTimesByWeekday(repeatCfg);
  const firstWeekday = TASK_REPEAT_WEEKDAY_MAP.find((day) => repeatCfg[day]);
  const startTime = firstWeekday
    ? getRepeatStartTimeForWeekday(repeatCfg, firstWeekday)
    : repeatCfg.startTime;
  const timeStr = hasDifferentTimes
    ? translateService.instant(T.F.TASK_REPEAT.F.VARYING_TIMES)
    : startTime && isValidSplitTime(startTime)
      ? dateTimeFormatService
        ? dateTimeFormatService.formatTime(
            getDateTimeFromClockString(startTime, new Date()),
          )
        : new Date(getDateTimeFromClockString(startTime, new Date())).toLocaleTimeString(
            locale,
            {
              hour: 'numeric',
              minute: 'numeric',
            },
          )
      : '';

  if (repeatCfg.repeatFromCompletionDate) {
    const [key, params] = getAfterCompletionInfoText(repeatCfg);
    return timeStr
      ? [
          T.F.TASK_REPEAT.ADD_INFO_PANEL.WITH_TIME,
          { repeatStr: translateService.instant(key, params), timeStr },
        ]
      : [key, params];
  }

  if (repeatCfg.repeatEvery !== 1) {
    switch (repeatCfg.repeatCycle) {
      case 'DAILY':
        return [
          timeStr
            ? T.F.TASK_REPEAT.ADD_INFO_PANEL.EVERY_X_DAILY_AND_TIME
            : T.F.TASK_REPEAT.ADD_INFO_PANEL.EVERY_X_DAILY,
          { timeStr, x: repeatCfg.repeatEvery },
        ];
      case 'WEEKLY': {
        const localWeekDays = getWeekdaysMin(weekdayLocale);
        const daysStr = TASK_REPEAT_WEEKDAY_MAP.filter((day) => repeatCfg[day])
          .map((day) => localWeekDays[TASK_REPEAT_WEEKDAY_MAP.indexOf(day)])
          .join(', ');
        return [
          timeStr
            ? T.F.TASK_REPEAT.ADD_INFO_PANEL.EVERY_X_WEEKLY_AND_TIME
            : T.F.TASK_REPEAT.ADD_INFO_PANEL.EVERY_X_WEEKLY,
          { timeStr, x: repeatCfg.repeatEvery, daysStr },
        ];
      }
      case 'MONTHLY':
        return [
          timeStr
            ? T.F.TASK_REPEAT.ADD_INFO_PANEL.EVERY_X_MONTHLY_AND_TIME
            : T.F.TASK_REPEAT.ADD_INFO_PANEL.EVERY_X_MONTHLY,
          { timeStr, x: repeatCfg.repeatEvery },
        ];
      case 'YEARLY':
        return [
          timeStr
            ? T.F.TASK_REPEAT.ADD_INFO_PANEL.EVERY_X_YEARLY_AND_TIME
            : T.F.TASK_REPEAT.ADD_INFO_PANEL.EVERY_X_YEARLY,
          { timeStr, x: repeatCfg.repeatEvery },
        ];
    }
    return [
      timeStr
        ? T.F.TASK_REPEAT.ADD_INFO_PANEL.CUSTOM_AND_TIME
        : T.F.TASK_REPEAT.ADD_INFO_PANEL.CUSTOM,
      { timeStr },
    ];
  }

  switch (repeatCfg.repeatCycle) {
    case 'DAILY':
      // case 'DAILY':
      //   return [
      //     timeStr
      //       ? T.F.TASK_REPEAT.ADD_INFO_PANEL.DAILY_AND_TIME
      //       : T.F.TASK_REPEAT.ADD_INFO_PANEL.DAILY,
      //     { timeStr },
      //   ];

      return [
        timeStr
          ? T.F.TASK_REPEAT.ADD_INFO_PANEL.DAILY_AND_TIME
          : T.F.TASK_REPEAT.ADD_INFO_PANEL.DAILY,
        { timeStr },
      ];

    case 'WEEKLY':
      const localWeekDays = getWeekdaysMin(weekdayLocale);
      const enabledDays = TASK_REPEAT_WEEKDAY_MAP.filter((day) => repeatCfg[day]);

      if (enabledDays.length === 1) {
        const enabledDayIndex = TASK_REPEAT_WEEKDAY_MAP.findIndex(
          (day) => repeatCfg[day],
        );
        const weekDayDate = new Date(Date.UTC(2026, 0, 4 + enabledDayIndex));
        const weekdayStr = weekDayDate.toLocaleDateString(weekdayLocale, {
          weekday: 'short',
          timeZone: 'UTC',
        });
        return [
          timeStr
            ? T.F.TASK_REPEAT.ADD_INFO_PANEL.WEEKLY_CURRENT_WEEKDAY_AND_TIME
            : T.F.TASK_REPEAT.ADD_INFO_PANEL.WEEKLY_CURRENT_WEEKDAY,
          {
            weekdayStr,
            timeStr,
          },
        ];
      }

      if (
        enabledDays.length === 5 &&
        JSON.stringify(enabledDays) ===
          JSON.stringify(['monday', 'tuesday', 'wednesday', 'thursday', 'friday'])
      ) {
        return [
          timeStr
            ? T.F.TASK_REPEAT.ADD_INFO_PANEL.MONDAY_TO_FRIDAY_AND_TIME
            : T.F.TASK_REPEAT.ADD_INFO_PANEL.MONDAY_TO_FRIDAY,
          { timeStr },
        ];
      }

      const daysStr = enabledDays
        .map((day, index) => localWeekDays[TASK_REPEAT_WEEKDAY_MAP.indexOf(day)])
        .join(', ');
      return [
        timeStr
          ? T.F.TASK_REPEAT.ADD_INFO_PANEL.CUSTOM_WEEKLY_AND_TIME
          : T.F.TASK_REPEAT.ADD_INFO_PANEL.CUSTOM_WEEKLY,
        {
          timeStr,
          daysStr,
        },
      ];

    case 'MONTHLY':
      if (hasNthWeekdayAnchor(repeatCfg)) {
        const weekDayDate = new Date(Date.UTC(2026, 0, 4 + repeatCfg.monthlyWeekday));
        const weekdayStr = weekDayDate.toLocaleDateString(weekdayLocale, {
          weekday: 'long',
          timeZone: 'UTC',
        });

        let ordinalKey = '';
        if (repeatCfg.monthlyWeekOfMonth === -1) {
          ordinalKey = T.F.TASK_REPEAT.F.ORD_LAST_NTH;
        } else {
          const ordinalKeys = [
            T.F.TASK_REPEAT.F.ORD_FIRST_NTH,
            T.F.TASK_REPEAT.F.ORD_SECOND_NTH,
            T.F.TASK_REPEAT.F.ORD_THIRD_NTH,
            T.F.TASK_REPEAT.F.ORD_FOURTH_NTH,
          ];
          ordinalKey = ordinalKeys[repeatCfg.monthlyWeekOfMonth - 1] || '';
        }

        if (ordinalKey) {
          const ordinalStr = translateService.instant(ordinalKey);

          return [
            timeStr
              ? T.F.TASK_REPEAT.ADD_INFO_PANEL.MONTHLY_NTH_WEEKDAY_AND_TIME
              : T.F.TASK_REPEAT.ADD_INFO_PANEL.MONTHLY_NTH_WEEKDAY,
            {
              ordinalStr,
              weekdayStr,
              timeStr,
            },
          ];
        }
      }

      if (repeatCfg.monthlyLastDay) {
        return [
          timeStr
            ? T.F.TASK_REPEAT.ADD_INFO_PANEL.MONTHLY_LAST_DAY_AND_TIME
            : T.F.TASK_REPEAT.ADD_INFO_PANEL.MONTHLY_LAST_DAY,
          { timeStr },
        ];
      }

      const dateDayStr = dateStrToUtcDate(
        getEffectiveRepeatStartDate(repeatCfg),
      ).toLocaleDateString(locale, {
        day: 'numeric',
        // Repeat rules use Gregorian dates, even when the locale defaults to another calendar.
        calendar: 'gregory',
      });

      return [
        timeStr
          ? T.F.TASK_REPEAT.ADD_INFO_PANEL.MONTHLY_CURRENT_DATE_AND_TIME
          : T.F.TASK_REPEAT.ADD_INFO_PANEL.MONTHLY_CURRENT_DATE,
        {
          dateDayStr,
          timeStr,
        },
      ];

    case 'YEARLY':
      const dayAndMonthStr = dateStrToUtcDate(
        getEffectiveRepeatStartDate(repeatCfg),
      ).toLocaleDateString(locale, {
        day: 'numeric',
        month: 'numeric',
        calendar: 'gregory',
      });

      return [
        timeStr
          ? T.F.TASK_REPEAT.ADD_INFO_PANEL.YEARLY_CURRENT_DATE_AND_TIME
          : T.F.TASK_REPEAT.ADD_INFO_PANEL.YEARLY_CURRENT_DATE,
        {
          dayAndMonthStr,
          timeStr,
        },
      ];

    default:
      return [
        timeStr
          ? T.F.TASK_REPEAT.ADD_INFO_PANEL.CUSTOM_AND_TIME
          : T.F.TASK_REPEAT.ADD_INFO_PANEL.CUSTOM,
        { timeStr },
      ];
  }

  return ['???????', {}];
};

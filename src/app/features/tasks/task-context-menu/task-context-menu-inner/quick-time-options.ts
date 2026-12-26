import { T } from 'src/app/t.const';
import { combineDateAndTime } from '../../../../util/combine-date-and-time';

export type QuickTimeOptionId =
  | 'previous'
  | 'oneHourBefore'
  | 'morning'
  | 'evening'
  | 'custom';

export interface QuickTimeOption {
  id: QuickTimeOptionId;
  icon: string;
  labelKey: string;
}

export const QUICK_TIME_OPTIONS: readonly QuickTimeOption[] = [
  {
    id: 'previous',
    icon: 'history',
    labelKey: T.F.TASK.D_SCHEDULE_TASK.QA_TIME_PREVIOUS,
  },
  {
    id: 'oneHourBefore',
    icon: 'notifications',
    labelKey: T.F.TASK.D_SCHEDULE_TASK.QA_TIME_ONE_HOUR_BEFORE,
  },
  {
    id: 'morning',
    icon: 'wb_sunny',
    labelKey: T.F.TASK.D_SCHEDULE_TASK.QA_TIME_MORNING,
  },
  {
    id: 'evening',
    icon: 'wb_twilight',
    labelKey: T.F.TASK.D_SCHEDULE_TASK.QA_TIME_EVENING,
  },
  {
    id: 'custom',
    icon: 'access_time',
    labelKey: T.F.TASK.D_SCHEDULE_TASK.QA_TIME_CUSTOM,
  },
];

export const getQuickTimeDueDate = (args: {
  option: Exclude<QuickTimeOptionId, 'custom'>;
  selectedDay: Date;
  startOfNextDayDiffMs: number;
  existingDueWithTime?: number | null;
}): Date | null => {
  const { option, selectedDay, startOfNextDayDiffMs } = args;

  if (option === 'previous' || option === 'oneHourBefore') {
    if (typeof args.existingDueWithTime !== 'number') {
      return null;
    }
    return combineDateAndTime(
      selectedDay,
      new Date(args.existingDueWithTime),
      startOfNextDayDiffMs,
    );
  }

  const time = new Date(selectedDay);
  time.setHours(option === 'morning' ? 9 : 18, 0, 0, 0);
  return combineDateAndTime(selectedDay, time, startOfNextDayDiffMs);
};

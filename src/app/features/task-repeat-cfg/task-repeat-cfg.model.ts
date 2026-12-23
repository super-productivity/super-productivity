import { EntityState } from '@ngrx/entity';
import { Task, TaskReminderOptionId } from '../tasks/task.model';
import { getDbDateStr } from '../../util/get-db-date-str';

export type TaskRepeatWeekday =
  | 'sunday'
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday';

export const TASK_REPEAT_WEEKDAY_MAP: TaskRepeatWeekday[] = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

export type RepeatCycleOption = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type RepeatQuickSetting =
  | 'DAILY'
  | 'WEEKLY_CURRENT_WEEKDAY'
  | 'MONTHLY_CURRENT_DATE'
  | 'MONTHLY_FIRST_DAY'
  | 'MONTHLY_LAST_DAY'
  | 'MONTHLY_NTH_WEEKDAY'
  | 'MONDAY_TO_FRIDAY'
  | 'YEARLY_CURRENT_DATE'
  | 'CUSTOM';

// MONTHLY Nth-weekday anchor (issue #6040). Both fields together form an
// anchor like "first Thursday" or "last Monday"; either field absent /
// out-of-range falls back to legacy day-of-month recurrence.
// 1..4 = 1st through 4th occurrence; -1 = last occurrence in the month
export type MonthlyWeekOfMonth = 1 | 2 | 3 | 4 | -1;
// 0 = Sunday … 6 = Saturday (matches Date.getDay() and TASK_REPEAT_WEEKDAY_MAP)
export type MonthlyWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface TaskRepeatCfgCopy {
  id: string;
  projectId: string | null;
  // TODO remove at some point
  lastTaskCreation?: number;
  lastTaskCreationDay?: string;
  title: string | null;
  tagIds: string[];
  /**
   * @deprecated No longer configurable via UI. Kept for backwards compatibility.
   * order<=0 → task inserted at top; order>0 → task inserted at bottom.
   */
  order: number;
  defaultEstimate?: number;
  /** Default for new occurrences; absent on older configs means no priority. */
  priority?: Task['priority'];
  startTime?: string;
  // Optional per-weekday start-time overrides; absent keys use `startTime`.
  weekdayStartTimes?: Partial<Record<TaskRepeatWeekday, string>>;
  remindAt?: TaskReminderOptionId;
  // Days from an occurrence's day to its deadline day; unset = no deadline.
  deadlineOffsetDays?: number;

  // actual repeat cfg fields
  isPaused: boolean;
  // First day (YYYY-MM-DD) a paused series adds copies again; unset = paused
  // until resumed by hand. Only read while `isPaused`; read it through
  // `isRepeatCfgPaused`. Optional on purpose: released clients lack it and
  // read such a series as plainly paused (#4865).
  resumeOnDay?: string;
  // has no direct effect, but is used to update values inside form
  quickSetting: RepeatQuickSetting;
  repeatCycle: RepeatCycleOption;
  // worklog string; only in effect for monthly/yearly
  startDate?: string;
  // Inclusive last day (YYYY-MM-DD) an occurrence may fall on; unset = repeat
  // forever. Optional on purpose: existing persisted configs lack it (#10091).
  repeatUntilDay?: string;
  repeatEvery: number;
  monday?: boolean;
  tuesday?: boolean;
  wednesday?: boolean;
  thursday?: boolean;
  friday?: boolean;
  saturday?: boolean;
  sunday?: boolean;

  // MONTHLY-only: when both fields are set and in range, the recurrence
  // anchors to the Nth weekday of each month instead of the numeric day.
  // Anchor presence is the discriminator — there is no separate mode field.
  // Issue #6040.
  monthlyWeekOfMonth?: MonthlyWeekOfMonth;
  monthlyWeekday?: MonthlyWeekday;

  // MONTHLY-only: when true, the recurrence anchors to the last calendar day
  // of every month (28/29/30/31) regardless of `startDate`'s day-of-month.
  // Decouples the anchor from `startDate` so the first occurrence is never
  // backdated. Mutually exclusive with the Nth-weekday anchor above; if a
  // malformed payload sets both, the Nth-weekday anchor wins (checked first
  // by all recurrence calc utils). Issue #7726.
  monthlyLastDay?: boolean;

  // advanced
  notes: string | undefined;
  // ... possible sub tasks & attachments
  shouldInheritSubtasks?: boolean;
  // Base new start date on completion date
  repeatFromCompletionDate?: boolean;
  // Only create next task after current one is completed (prevents pile-up of uncompleted recurring tasks)
  waitForCompletion?: boolean;
  // new UX: disable auto update checkbox (auto-update is default)
  disableAutoUpdateSubtasks?: boolean;
  subTaskTemplates?: {
    title: string;
    timeEstimate?: number;
    notes?: string;
  }[];
  // Exception list for deleted instances (ISO date strings YYYY-MM-DD)
  deletedInstanceDates?: string[];
  // When true, missed/overdue instances are silently skipped instead of being created
  skipOverdue?: boolean;
}

export type TaskRepeatCfg = Readonly<TaskRepeatCfgCopy>;

export type TaskRepeatCfgState = EntityState<TaskRepeatCfg>;

export const DEFAULT_TASK_REPEAT_CFG: Omit<TaskRepeatCfgCopy, 'id'> = {
  lastTaskCreation: Date.now(),
  // eslint-disable-next-line local-rules/no-calendar-today -- evaluated once at load, before the config is known
  lastTaskCreationDay: getDbDateStr(),
  title: null,
  defaultEstimate: undefined,

  // id: undefined,
  projectId: null,

  startTime: undefined,
  weekdayStartTimes: undefined,
  startDate: undefined,
  repeatEvery: 1,
  remindAt: undefined,
  isPaused: false,
  quickSetting: 'DAILY',
  repeatCycle: 'WEEKLY',
  repeatFromCompletionDate: false,
  waitForCompletion: false,
  monday: true,
  tuesday: true,
  wednesday: true,
  thursday: true,
  friday: true,
  saturday: false,
  sunday: false,
  tagIds: [],
  order: 0,

  notes: undefined,
  shouldInheritSubtasks: false,
  disableAutoUpdateSubtasks: false,
  // Safe baseline only. New configs get a schedule-aware default at creation
  // (ON for a plain everyday schedule) via getDefaultSkipOverdue — see
  // dialog-edit-task-repeat-cfg/get-default-skip-overdue.ts. Keep this false so
  // fixtures and any non-dialog spread inherit the conservative value.
  skipOverdue: false,
};

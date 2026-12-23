import { computed, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslateService } from '@ngx-translate/core';
import { distinctUntilChanged } from 'rxjs';
import { T } from '../../../t.const';
import { DateService } from '../../../core/date/date.service';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { msToString } from '../../../ui/duration/ms-to-string.pipe';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { getDateTimeFromClockString } from '../../../util/get-date-time-from-clock-string';
import { isSingleEmoji } from '../../../util/extract-first-emoji';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { getDiffInDays } from '../../../util/get-diff-in-days';
import { isValidSplitTime } from '../../../util/is-valid-split-time';
import { normalizeClockStr } from '../../../util/normalize-clock-str';
import { unique } from '../../../util/unique';
import { MenuTreeService } from '../../menu-tree/menu-tree.service';
import { DEFAULT_PROJECT_ICON } from '../../project/project.const';
import { Project } from '../../project/project.model';
import { ProjectService } from '../../project/project.service';
import { Tag } from '../../tag/tag.model';
import { TagService } from '../../tag/tag.service';
import { buildRepeatQuickSettingOptions } from '../../task-repeat-cfg/dialog-edit-task-repeat-cfg/build-repeat-quick-setting-options';
import { getRepeatDueWithTime } from '../../task-repeat-cfg/store/get-repeat-due-with-time.util';
import {
  RepeatCycleOption,
  RepeatQuickSetting,
} from '../../task-repeat-cfg/task-repeat-cfg.model';
import { TASK_PRIORITY_LABEL_KEY, TASK_PRIORITY_LEVELS } from '../task-priority.const';
import { Task, TaskReminderOptionId } from '../task.model';
import { TaskService } from '../task.service';
import {
  ADD_TASK_BAR_FIELDS,
  AddTaskBarChoice,
  AddTaskBarField,
  CHRONO_SUGGESTIONS,
  ESTIMATE_OPTIONS,
  REPEAT_SUGGESTIONS,
} from './add-task-bar.const';
import { AddTaskBarParserService } from './add-task-bar-parser.service';
import { AddTaskBarStateService } from './add-task-bar-state.service';
import { DateField, getTypedDay, getTypedTime, TypedDate } from './typed-value';
import { getProjectDisplayTitle } from '../../../util/get-project-display-title.util';

const NR_OF_DAYS = 7;
const NR_OF_TIMES = 4;
const DAY_TIMES = ['09:00', '12:00', '15:00', '18:00', '21:00'];
const MAX_PHRASES = 10;
const MAX_PARENT_TASKS = 10;
const HALF_HOUR = 30 * 60 * 1000;

// The short syntax ends a one-word tag at these, so its title cannot be typed
const UNTYPEABLE_TAG_REG_EX = /^\S*[()+#@!|]\S*$/;
// It ends the title of a project before these
const UNTYPEABLE_PROJECT_REG_EX = /\s(?:[#@]|t?\d+[mh]\b)/i;

// Label for an interval recurrence, which has no entry in the quick-setting
// list. Only reached for counts >= 2 (an interval of 1 is parsed as the
// equivalent preset), so the plural wording always fits.
const INTERVAL_LABEL_KEYS: Record<RepeatCycleOption, string> = {
  DAILY: T.F.TASK_REPEAT.F.Q_EVERY_X_DAYS,
  WEEKLY: T.F.TASK_REPEAT.F.Q_EVERY_X_WEEKS,
  MONTHLY: T.F.TASK_REPEAT.F.Q_EVERY_X_MONTHS,
  YEARLY: T.F.TASK_REPEAT.F.Q_EVERY_X_YEARS,
};

const TYPED_REPEAT: Partial<Record<RepeatQuickSetting, string>> = {
  DAILY: 'daily',
  MONDAY_TO_FRIDAY: 'every weekday',
  MONTHLY_CURRENT_DATE: 'monthly',
  YEARLY_CURRENT_DATE: 'yearly',
};

type AddTaskBarIcon = Pick<AddTaskBarChoice, 'icon' | 'isEmoji' | 'color'>;

const getIcon = (icon: string, color?: string): AddTaskBarIcon => ({
  icon,
  isEmoji: isSingleEmoji(icon),
  color,
});

// While "@tomorrow 3" is typed, the day is known and the time is not. While "@tom"
// or "@3" is typed, neither is, whatever the bar has set.
const isTimeKnown = (typed?: TypedDate): boolean =>
  !typed || (!typed.rest && !typed.times.length);
const isDayKnown = (typed?: TypedDate): boolean =>
  isTimeKnown(typed) || typed?.dayPart !== '';

/** The choices for each value of the new task, and the labels of its values. */
@Injectable()
export class AddTaskBarChoicesService {
  private readonly _stateService = inject(AddTaskBarStateService);
  private readonly _parserService = inject(AddTaskBarParserService);
  private readonly _projectService = inject(ProjectService);
  private readonly _tagService = inject(TagService);
  private readonly _menuTreeService = inject(MenuTreeService);
  private readonly _dateService = inject(DateService);
  private readonly _dateTimeFormatService = inject(DateTimeFormatService);
  private readonly _translateService = inject(TranslateService);
  private readonly _allTasks = toSignal(
    inject(TaskService).allTasks$.pipe(
      distinctUntilChanged(
        (previous, current) =>
          previous.length === current.length &&
          previous.every(
            (task, i) =>
              task.id === current[i].id &&
              task.title === current[i].title &&
              task.projectId === current[i].projectId,
          ),
      ),
    ),
    { initialValue: [] },
  );

  // Includes menu-hidden projects: hiding only affects the sidebar (#8207)
  readonly allProjects = this._projectService.listInTreeOrder;
  readonly allTags = this._tagService.tagsNoMyDayAndNoListInTreeOrder;
  readonly allTasks = this._allTasks;

  // The projects that a typed title finds. If several share it, that is the first.
  private readonly _typeableProjects = computed(() => {
    const titles = new Set<string>();
    return this.allProjects().filter(({ title }) => {
      const isFirst = !titles.has(title.toLowerCase());
      titles.add(title.toLowerCase());
      return isFirst && !UNTYPEABLE_PROJECT_REG_EX.test(title);
    });
  });

  readonly selectedProject = computed(() =>
    this.allProjects().find((p) => p.id === this._stateService.state().projectId),
  );
  /** The picked and the typed tags. */
  readonly selectedTags = computed(() => {
    const { tagIds, tagIdsFromTxt } = this._stateService.state();
    return this.allTags().filter(
      (tag) => tagIds.includes(tag.id) || tagIdsFromTxt.includes(tag.id),
    );
  });

  /** The fields that have a value, in the order of their buttons. */
  readonly setFields = computed(() => {
    const state = this._stateService.state();
    const isSet: Record<AddTaskBarField, boolean> = {
      project: !!this.selectedProject(),
      due: !!state.date,
      tags: !!this.selectedTags().length || !!state.newTagTitles.length,
      estimate: !!state.estimate,
      priority: !!state.priority,
      deadline: !!state.deadlineDate,
      repeat: !!state.repeat,
    };
    return (Object.keys(ADD_TASK_BAR_FIELDS) as AddTaskBarField[]).filter(
      (field) => isSet[field],
    );
  });

  // The day the user chose, which is what every option here re-derives from —
  // so a label can never name a different weekday than the config it saves
  // recurs on. Not always the config's `startDate`: submitting a workday
  // recurrence rolls a weekend day forward to the Monday. That does not break
  // the guarantee, because the only preset that is rolled is the one whose
  // label names no weekday ("Workdays"); a preset whose label does name one
  // derives its own anchor from this date and is never rolled.
  //
  // The no-date fallback is the *logical* today, matching the `todayStr()` the
  // submit path falls back to. A wall-clock `new Date()` would name yesterday's
  // weekday between midnight and the configured start of the next day, so the
  // label and the saved config would disagree in exactly that window.
  private readonly _repeatRefDate = computed(() => {
    const dateStr = this._stateService.state().date;
    return dateStr ? dateStrToUtcDate(dateStr) : this._dateService.getLogicalTodayDate();
  });

  readonly repeatQuickOptions = computed(() =>
    buildRepeatQuickSettingOptions(
      this._repeatRefDate(),
      this._dateTimeFormatService.currentLocale(),
      this._translateService,
      // Spelled-out weekday follows the UI language under the ISO option, so it
      // isn't shown in Swedish (the `sv` sentinel); #8987 follow-up.
      this._dateTimeFormatService.textLocale(),
    ),
  );

  readonly repeatLabel = computed<string | null>(() => {
    const repeat = this._stateService.state().repeat;
    if (!repeat) {
      return null;
    }
    if (repeat.type === 'INTERVAL') {
      return this._translateService.instant(INTERVAL_LABEL_KEYS[repeat.repeatCycle], {
        count: repeat.repeatEvery,
        // Only read by the weekly label; a weekly cycle always recurs on the
        // first occurrence's weekday, whether the phrase named it ("@every 2
        // fridays") or took today's ("@every 2 weeks")
        weekdayStr: this._getWeekday(this._repeatRefDate(), 'long'),
      });
    }
    const value = repeat.type === 'DIALOG' ? 'CUSTOM' : repeat.quickSetting;
    return this.repeatQuickOptions().find((o) => o.value === value)?.label ?? null;
  });

  getProjectLabel(project: Project): string {
    return getProjectDisplayTitle(project, this._translateService);
  }

  getProjectIcon({ icon, theme }: Project): AddTaskBarIcon {
    return getIcon(icon || DEFAULT_PROJECT_ICON, theme?.primary);
  }

  getTagIcon({ icon, color, theme }: Tag): AddTaskBarIcon {
    return getIcon(icon || ADD_TASK_BAR_FIELDS.tags.icon, color || theme?.primary);
  }

  /** "Today", "Tomorrow", "Thu 24" within a week, else "Dec 31". */
  getDayLabel(dayStr: string): string {
    const day = dateStrToUtcDate(dayStr);
    const daysAhead = getDiffInDays(this._dateService.getLogicalTodayDate(), day);
    if (daysAhead === 0) {
      return this._translateService.instant(T.F.TASK.ADD_TASK_BAR.TODAY);
    }
    if (daysAhead === 1) {
      return this._translateService.instant(T.F.TASK.ADD_TASK_BAR.TOMORROW);
    }
    if (daysAhead > 1 && daysAhead < NR_OF_DAYS) {
      return `${this._getWeekday(day, 'short')} ${day.getDate()}`;
    }
    // Spelled-out `month: 'short'` name follows the UI language under the ISO
    // option, so it isn't shown in Swedish (the `sv` sentinel); #8987 follow-up.
    return day.toLocaleDateString(this._dateTimeFormatService.textLocale(), {
      month: 'short',
      day: 'numeric',
    });
  }

  getTimeLabel(time: string): string {
    // Never let a malformed time crash change detection via the "Invalid clock
    // string" guard (#7802). Recover a stray seconds component, then fall back
    // to the raw string for genuinely invalid values rather than throwing.
    const normalized = normalizeClockStr(time);
    return isValidSplitTime(normalized)
      ? this._dateTimeFormatService.formatTime(
          getDateTimeFromClockString(normalized, new Date()),
        )
      : time;
  }

  /** A set date as one label. For today, the time says enough. */
  getDateLabel(day: string, time?: string | null): string {
    if (!time) {
      return this.getDayLabel(day);
    }
    return day === this._dateService.todayStr()
      ? this.getTimeLabel(time)
      : `${this.getDayLabel(day)} ${this.getTimeLabel(time)}`;
  }

  getProjects(): AddTaskBarChoice[] {
    const folders = this._menuTreeService.projectFolderMap();
    const typeableProjects = new Set(this._typeableProjects());
    const { projectId } = this._stateService.state();
    return this.allProjects().map((project) => ({
      id: project.id,
      label: this.getProjectLabel(project),
      isSet: project.id === projectId,
      ...this.getProjectIcon(project),
      folder: folders.get(project.id),
      typedAs: typeableProjects.has(project) ? project.title : undefined,
      pick: () => this._parserService.applyUserProjectPick(project.id),
    }));
  }

  getTags(): AddTaskBarChoice[] {
    const folders = this._menuTreeService.tagFolderMap();
    const selectedTags = this.selectedTags();
    return this.allTags().map((tag) => {
      const isSet = selectedTags.includes(tag);
      return {
        id: tag.id,
        label: tag.title,
        isSet,
        isKeepOpen: true,
        ...this.getTagIcon(tag),
        folder: folders.get(tag.id),
        typedAs: UNTYPEABLE_TAG_REG_EX.test(tag.title) ? undefined : tag.title,
        pick: () => (isSet ? this.removeTag(tag) : this._stateService.toggleTag(tag)),
      };
    });
  }

  getParentTasks(query: string): AddTaskBarChoice[] {
    const search = query.trim().toLowerCase();
    const seenTitles = new Set<string>();
    return this.allTasks()
      .filter(({ title }) => {
        const normalizedTitle = title.trim().toLowerCase();
        if (!normalizedTitle.includes(search) || seenTitles.has(normalizedTitle)) {
          return false;
        }
        seenTitles.add(normalizedTitle);
        return true;
      })
      .slice(0, MAX_PARENT_TASKS)
      .map(({ id, title }: Task) => ({
        id,
        label: title.trim(),
        typedAs: title.trim(),
        icon: 'account_tree',
      }));
  }

  getEstimates(): AddTaskBarChoice[] {
    const { estimate } = this._stateService.state();
    const options = ESTIMATE_OPTIONS.map(({ ms }) => ms);
    return unique(estimate ? [...options, estimate] : options)
      .sort((a, b) => a - b)
      .map((ms) => ({
        id: `${ms}`,
        label: msToString(ms),
        isSet: ms === estimate,
        pick: () =>
          ms === estimate
            ? this.clear('estimate')
            : this._parserService.applyUserEstimatePick(ms),
      }));
  }

  getPriorities(): AddTaskBarChoice[] {
    const { priority } = this._stateService.state();
    return TASK_PRIORITY_LEVELS.map((level) => ({
      id: `${level}`,
      label: this._translateService.instant(TASK_PRIORITY_LABEL_KEY[level]),
      isSet: level === priority,
      priority: level,
      pick: () =>
        this._parserService.applyUserPriorityPick(level === priority ? null : level),
    }));
  }

  getRepeats(): AddTaskBarChoice[] {
    const { repeat } = this._stateService.state();
    const presets = this.repeatQuickOptions().map(({ value, label, icon }) => {
      const isSet =
        repeat?.type === 'DIALOG'
          ? value === 'CUSTOM'
          : repeat?.type === 'PRESET' && value === repeat.quickSetting;
      return {
        id: value,
        label,
        icon,
        isSet,
        pick: () =>
          isSet
            ? this.clear('repeat')
            : this._parserService.applyUserRepeatPick(
                value === 'CUSTOM'
                  ? { type: 'DIALOG' }
                  : { type: 'PRESET', quickSetting: value },
              ),
      };
    });
    // "@every 2 days" has no preset
    return repeat?.type === 'INTERVAL'
      ? [
          {
            id: 'INTERVAL',
            label: this.repeatLabel() ?? '',
            icon: 'repeat',
            isSet: true,
            pick: () => this.clear('repeat'),
          },
          ...presets,
        ]
      : presets;
  }

  /** The next days, and the dialog for others. `typed` is a date being typed. */
  getDays(field: DateField, typed?: TypedDate): AddTaskBarChoice[] {
    const { day: currentDay } = this._getDate(field);
    const setDay = isDayKnown(typed) ? currentDay : null;
    const days = Array.from({ length: NR_OF_DAYS }, (_, i) => this._getDayAhead(i));
    const isOtherDaySet = !!setDay && !days.includes(setDay);
    const now = new Date();
    return [
      ...days.map((day) => {
        const time = isTimeKnown(typed) ? this._getTimeFor(field, day) : null;
        return {
          id: day,
          label: this.getDayLabel(day),
          isSet: day === setDay,
          // Picked once more, the set day just closes the panel
          isKeepOpen: day !== setDay,
          typedAs: [getTypedDay(day, now), time && this._getTypedTime(time)]
            .filter(Boolean)
            .join(' '),
          pick: () => this._pickDay(field, day),
        };
      }),
      {
        id: 'OTHER_DAY',
        label: isOtherDaySet
          ? this.getDayLabel(setDay)
          : this._translateService.instant(T.F.TASK.ADD_TASK_BAR.OTHER_DAY),
        isSet: isOtherDaySet,
        dialog: field,
      },
    ];
  }

  /** Some times of the day, the set one, and those a typed hour can stand for. */
  getTimes(field: DateField, typed?: TypedDate): AddTaskBarChoice[] {
    const { day: currentDay, time: currentTime } = this._getDate(field);
    const day = isDayKnown(typed) ? currentDay : null;
    const setTime = isTimeKnown(typed) ? currentTime : null;
    const typedDay = typed?.dayPart || (day ? getTypedDay(day, new Date()) : '');
    const today = this._dateService.todayStr();
    const times = DAY_TIMES.filter((time) => day !== today || this._isAhead(day, time));
    return [
      ...unique([
        ...times.slice(0, NR_OF_TIMES),
        ...(typed?.times ?? []),
        ...(setTime ? [setTime] : []),
      ])
        .sort()
        .map((time) => ({
          id: time,
          label: this.getTimeLabel(time),
          isSet: time === setTime,
          // Picked once more, the set time comes off again
          isKeepOpen: time === setTime,
          typedAs:
            time === setTime
              ? typedDay
              : `${typedDay} ${this._getTypedTime(time)}`.trim(),
          pick: () => this._pickTime(field, time),
        })),
      {
        id: 'OTHER_TIME',
        label: this._translateService.instant(T.F.TASK.ADD_TASK_BAR.OTHER_TIME),
        dialog: field,
      },
    ];
  }

  /** Phrases that `query` can become, except for those that `days` offer already. */
  getPhrases(
    field: DateField,
    query: string,
    days: AddTaskBarChoice[],
  ): AddTaskBarChoice[] {
    const phrases = [
      // A typed hour brings up its times by itself
      ...CHRONO_SUGGESTIONS.filter((phrase) => !/^at \d/.test(phrase)),
      ...(field === 'due' ? REPEAT_SUGGESTIONS : []),
    ].filter((phrase) => !days.some((day) => day.typedAs === phrase));
    return [
      ...phrases.filter((phrase) => phrase.startsWith(query)),
      ...phrases.filter(
        (phrase) => !phrase.startsWith(query) && phrase.includes(` ${query}`),
      ),
    ]
      .slice(0, MAX_PHRASES)
      .map((phrase) => ({
        id: phrase,
        label: phrase[0].toUpperCase() + phrase.slice(1),
        icon: REPEAT_SUGGESTIONS.includes(phrase) ? 'repeat' : undefined,
        typedAs: phrase,
      }));
  }

  /** What to type for a field: its value, or a likely one. */
  getExample(field: AddTaskBarField): string | null {
    const { projectId, date, time, estimate, priority, repeat } =
      this._stateService.state();
    switch (field) {
      case 'project': {
        const project = this._typeableProjects().find(({ id }) => id === projectId);
        return project ? `+${project.title}` : null;
      }
      case 'due': {
        const day = getTypedDay(date || this._getDayAhead(1), new Date());
        return `@${day} ${this._getTypedTime(time || '15:00')}`;
      }
      case 'tags': {
        const tag = [...this.selectedTags(), ...this.allTags()].find(
          ({ title }) => !UNTYPEABLE_TAG_REG_EX.test(title),
        );
        return tag ? `#${tag.title}` : null;
      }
      case 'estimate':
        return msToString(estimate || HALF_HOUR).replace(' ', '');
      case 'priority':
        // p1 is the highest, level 3
        return `p${4 - (priority || 3)}`;
      case 'repeat':
        return `@${(repeat?.type === 'PRESET' && TYPED_REPEAT[repeat.quickSetting]) || 'every monday'}`;
      case 'deadline':
        return null;
    }
  }

  clear(field: Exclude<AddTaskBarField, 'project'>): void {
    const strip = (
      type: Parameters<AddTaskBarParserService['removeShortSyntaxFromInput']>[1],
    ): string =>
      this._parserService.removeShortSyntaxFromInput(this._stateService.inputTxt(), type);
    switch (field) {
      case 'due':
        return this._stateService.clearDate(strip('date'));
      case 'deadline':
        return this._stateService.clearDeadline(strip('deadline'));
      case 'tags':
        return this._stateService.clearTags(strip('tags'));
      case 'estimate':
        return this._stateService.clearEstimate(strip('estimate'));
      case 'repeat':
        return this._stateService.clearRepeatSetting(strip('repeat'));
      case 'priority':
        return this._parserService.applyUserPriorityPick(null);
    }
  }

  /** Takes one tag off, whether it was picked, typed or both. */
  removeTag({ id, title }: { id?: string; title: string }): void {
    const { tagIds } = this._stateService.state();
    this._stateService.updateTagIds(tagIds.filter((tagId) => tagId !== id));
    this._stateService.updateInputTxt(
      this._parserService.removeShortSyntaxFromInput(
        this._stateService.inputTxt(),
        'tags',
        title,
      ),
    );
  }

  private _getTypedTime(time: string): string {
    return getTypedTime(time, this._dateTimeFormatService.is24HourFormat());
  }

  private _getWeekday(day: Date, weekday: 'short' | 'long'): string {
    // Follows the UI language under the ISO option, so it isn't shown in Swedish
    // (the `sv` sentinel); #8987 follow-up.
    return day.toLocaleDateString(this._dateTimeFormatService.textLocale(), { weekday });
  }

  private _getDayAhead(nrOfDays: number): string {
    const day = this._dateService.getLogicalTodayDate();
    day.setDate(day.getDate() + nrOfDays);
    return getDbDateStr(day);
  }

  private _isAhead(dayStr: string, time: string): boolean {
    return (
      getRepeatDueWithTime(
        time,
        dateStrToUtcDate(dayStr),
        this._dateService.getStartOfNextDayDiffMs(),
      ) > Date.now()
    );
  }

  private _getDate(field: DateField): {
    day: string | null;
    time: string | null;
    remindOption: TaskReminderOptionId | null;
  } {
    const state = this._stateService.state();
    return field === 'due'
      ? { day: state.date, time: state.time, remindOption: state.remindOption }
      : {
          day: state.deadlineDate ?? null,
          time: state.deadlineTime ?? null,
          remindOption: state.deadlineRemindOption ?? null,
        };
  }

  /** The set time, unless it has already passed on `day`. */
  private _getTimeFor(field: DateField, day: string): string | null {
    const { time } = this._getDate(field);
    return time && (day !== this._dateService.todayStr() || this._isAhead(day, time))
      ? time
      : null;
  }

  private _pickDay(field: DateField, day: string): void {
    const { day: currentDay, remindOption } = this._getDate(field);
    if (day !== currentDay) {
      const time = this._getTimeFor(field, day);
      this._setDate(field, day, time, time ? remindOption : null);
    }
  }

  private _pickTime(field: DateField, time: string): void {
    const { day, time: currentTime, remindOption } = this._getDate(field);
    if (day && time === currentTime) {
      this._setDate(field, day, null, null);
      return;
    }
    // Without a day, the next time it is that late, like for a typed "@3pm"
    const today = this._dateService.todayStr();
    const nextDay = this._isAhead(today, time) ? today : this._getDayAhead(1);
    this._setDate(field, day || nextDay, time, remindOption);
  }

  private _setDate(
    field: DateField,
    day: string,
    time: string | null,
    remindOption: TaskReminderOptionId | null,
  ): void {
    if (field === 'due') {
      this._parserService.applyUserDatePick(day, time, remindOption);
    } else {
      this._parserService.applyUserDeadlinePick(day, time, remindOption);
    }
  }
}

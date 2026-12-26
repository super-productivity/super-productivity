import { BoardCfg, BoardPanelCfg } from '../../../../features/boards/boards.model';
import { LOCAL_ONLY_SYNC_KEYS } from '../../../../features/config/local-only-sync-settings.util';
import { GlobalConfigState } from '../../../../features/config/global-config.model';
import { MenuTreeFolderNode } from '../../../../features/menu-tree/store/menu-tree.model';
import { MetricCopy } from '../../../../features/metric/metric.model';
import { Note, NoteState } from '../../../../features/note/note.model';
import { PlannerState } from '../../../../features/planner/store/planner.reducer';
import { ProjectCopy } from '../../../../features/project/project.model';
import { Section } from '../../../../features/section/section.model';
import { SimpleCounterCopy } from '../../../../features/simple-counter/simple-counter.model';
import { TagCopy } from '../../../../features/tag/tag.model';
import { TaskRepeatCfgCopy } from '../../../../features/task-repeat-cfg/task-repeat-cfg.model';
import { TaskCopy, TaskState } from '../../../../features/tasks/task.model';
import { ArchiveModel } from '../../../../features/archive/archive.model';
import { TTWorkContextData } from '../../../../features/time-tracking/time-tracking.model';
import {
  PluginMetadata,
  PluginUserData,
} from '../../../../plugins/plugin-persistence.model';
import { AppStateSnapshot } from '../../../core/types/backup.types';

/**
 * How each field of each synced type is stored. The compiler refuses a model whose field
 * has no line here, so nobody can add one without deciding what happens to it.
 */
export type Rule =
  | 'id'
  /** A cell of its own: the newest write wins. */
  | 'cell'
  /** The same, but no reason to bring back something that was deleted elsewhere. */
  | 'view'
  /** Shares one cell with fields that only make sense together. */
  | `with ${string}`
  /** An object, one cell per setting in it, however deep. */
  | `keys ${string}`
  /** A set of ids, one cell per member. */
  | `set ${string}`
  /** A list of things with an id, one cell per thing. */
  | `items ${string}`
  /** A number per day, every device its own share, added up. */
  | `sum ${string}`
  /** A list of numbers that only grows: how often each occurs, added up. */
  | `tally ${string}`
  /** The earliest or latest any device has seen. */
  | 'min'
  | 'max'
  /** Handled by hand in the bridge, because its rule needs other fields or rows. */
  | 'own rule'
  /** Worked out from other rows. */
  | 'derived'
  /** Stays on the device. */
  | 'device';

type Rules<T> = { readonly [K in keyof Required<T>]: Rule };

const work = {
  id: 'id',
  title: 'cell',
  icon: 'cell',
  advancedCfg: 'keys adv',
  theme: 'keys theme',
  taskIds: 'derived',
} as const;

const TASK = {
  id: 'id',
  title: 'cell',
  notes: 'cell',
  created: 'cell',
  updated: 'cell',
  modified: 'derived',
  priority: 'cell',
  attachments: 'items att',
  // Only a task without subtasks has its own; a parent shows the sum.
  timeEstimate: 'own rule',
  timeSpent: 'derived',
  timeSpentOnDay: 'sum time',
  isDone: 'with done',
  doneOn: 'with done',
  wontDoOn: 'with done',
  // A subtask is where its parent is.
  projectId: 'own rule',
  parentId: 'cell',
  nestedUnderId: 'cell',
  subTaskIds: 'derived',
  tagIds: 'set tag',
  // The day, the time and the reminder: a time only counts on its day, a reminder only
  // for its time.
  dueDay: 'own rule',
  dueWithTime: 'own rule',
  remindAt: 'own rule',
  reminderId: 'cell',
  hasPlannedTime: 'cell',
  deadlineDay: 'with deadline',
  deadlineWithTime: 'with deadline',
  deadlineRemindAt: 'with deadline',
  repeatCfgId: 'cell',
  issueId: 'with issue',
  issueProviderId: 'with issue',
  issueType: 'with issue',
  issueWasUpdated: 'cell',
  issueLastUpdated: 'cell',
  issueAttachmentNr: 'cell',
  issueTimeTracked: 'cell',
  issuePoints: 'cell',
  issueLastSyncedValues: 'cell',
  _hideSubTasksMode: 'view',
} as const satisfies Rules<TaskCopy>;

const PROJECT = {
  ...work,
  backlogTaskIds: 'derived',
  noteIds: 'derived',
  created: 'cell',
  updated: 'cell',
  isArchived: 'cell',
  isDone: 'with done',
  doneOn: 'with done',
  isHiddenFromMenu: 'cell',
  isEnableBacklog: 'cell',
  issueIntegrationCfgs: 'cell',
} as const satisfies Rules<ProjectCopy>;

const TAG = {
  ...work,
  color: 'cell',
  created: 'cell',
  updated: 'cell',
} as const satisfies Rules<TagCopy>;

const NOTE = {
  id: 'id',
  projectId: 'cell',
  isPinnedToToday: 'cell',
  content: 'cell',
  imgUrl: 'cell',
  isLock: 'cell',
  backgroundColor: 'cell',
  created: 'cell',
  modified: 'derived',
} as const satisfies Rules<Note>;

const HABIT = {
  id: 'id',
  title: 'cell',
  isEnabled: 'cell',
  isHideButton: 'cell',
  icon: 'cell',
  type: 'cell',
  isTrackStreaks: 'cell',
  streakMinValue: 'cell',
  streakMode: 'cell',
  streakWeekDays: 'cell',
  streakWeeklyFrequency: 'cell',
  streakDirection: 'cell',
  countdownDuration: 'cell',
  countOnDay: 'sum count',
  // The app never syncs whether a stopwatch is running.
  isOn: 'device',
} as const satisfies Rules<SimpleCounterCopy>;

const REPEAT = {
  id: 'id',
  projectId: 'cell',
  lastTaskCreation: 'with created',
  lastTaskCreationDay: 'with created',
  title: 'cell',
  tagIds: 'set tag',
  order: 'cell',
  defaultEstimate: 'cell',
  priority: 'cell',
  startTime: 'with start',
  remindAt: 'with start',
  deadlineOffsetDays: 'cell',
  isPaused: 'with paused',
  resumeOnDay: 'with paused',
  // One schedule: mixing two of them would make a third that nobody chose.
  quickSetting: 'with schedule',
  repeatCycle: 'with schedule',
  startDate: 'with schedule',
  repeatEvery: 'with schedule',
  monday: 'with schedule',
  tuesday: 'with schedule',
  wednesday: 'with schedule',
  thursday: 'with schedule',
  friday: 'with schedule',
  saturday: 'with schedule',
  sunday: 'with schedule',
  monthlyWeekOfMonth: 'with schedule',
  monthlyWeekday: 'with schedule',
  monthlyLastDay: 'with schedule',
  repeatFromCompletionDate: 'with schedule',
  repeatUntilDay: 'cell',
  notes: 'cell',
  shouldInheritSubtasks: 'cell',
  waitForCompletion: 'cell',
  disableAutoUpdateSubtasks: 'cell',
  subTaskTemplates: 'cell',
  deletedInstanceDates: 'set skip',
  skipOverdue: 'cell',
} as const satisfies Rules<TaskRepeatCfgCopy>;

const SECTION = {
  id: 'id',
  contextId: 'cell',
  contextType: 'cell',
  title: 'cell',
  isExpanded: 'view',
  taskIds: 'derived',
} as const satisfies Rules<Section>;

const BOARD = {
  id: 'id',
  title: 'cell',
  cols: 'with layout',
  boardCols: 'with layout',
  panels: 'derived',
} as const satisfies Rules<BoardCfg>;

const PANEL = {
  id: 'id',
  title: 'cell',
  // Only an order: which tasks a panel shows comes from its filter.
  taskIds: 'view',
  includedTagIds: 'cell',
  excludedTagIds: 'cell',
  includedTagsMatch: 'cell',
  excludedTagsMatch: 'cell',
  projectIds: 'cell',
  taskDoneState: 'cell',
  scheduledState: 'cell',
  isParentTasksOnly: 'cell',
  sortBy: 'with sort',
  sortDir: 'with sort',
  sortByDue: 'with sort',
  sortKey: 'with sort',
  backlogState: 'cell',
  dueState: 'cell',
  deadlineState: 'cell',
  estimateRule: 'cell',
  timeSpentRule: 'cell',
  priorityRule: 'cell',
  isUntagged: 'cell',
} as const satisfies Rules<BoardPanelCfg>;

const FOLDER = {
  id: 'id',
  k: 'derived',
  name: 'cell',
  isExpanded: 'view',
  children: 'derived',
} as const satisfies Rules<MenuTreeFolderNode>;

const METRIC = {
  id: 'id',
  focusSessions: 'tally focus',
  notes: 'cell',
  remindTomorrow: 'cell',
  // The app only ever keeps one per day.
  reflections: 'cell',
  impactOfWork: 'cell',
  energyCheckin: 'cell',
  totalWorkMinutes: 'cell',
  completedTasks: 'cell',
  plannedTasks: 'cell',
} as const satisfies Rules<MetricCopy>;

const PLUGIN_DATA = { id: 'id', data: 'cell' } as const satisfies Rules<PluginUserData>;
const PLUGIN = { id: 'id', isEnabled: 'cell' } as const satisfies Rules<PluginMetadata>;

const SESSION = {
  s: 'min',
  e: 'max',
  b: 'sum b',
  bt: 'sum bt',
} as const satisfies Rules<TTWorkContextData>;

/** A settings section is one entry with a cell per setting; these stay on the device. */
export const DEVICE_SETTINGS: Readonly<Record<string, readonly string[]>> = {
  sync: LOCAL_ONLY_SYNC_KEYS,
};

export const SCHEMA = {
  task: TASK,
  project: PROJECT,
  tag: TAG,
  note: NOTE,
  habit: HABIT,
  repeat: REPEAT,
  section: SECTION,
  board: BOARD,
  panel: PANEL,
  folder: FOLDER,
  metric: METRIC,
  pluginData: PLUGIN_DATA,
  plugin: PLUGIN,
  tt: SESSION,
  /** One row per section; every setting is a cell, also one that a newer version adds. */
  config: {} as Record<string, Rule>,
  /** Differs per service, so every field is a cell. */
  provider: { id: 'id' } as Record<string, Rule>,
  /** Calendar events whose task was deleted: one row per calendar, one cell per event. */
  dismissed: { events: 'set event' } as Record<string, Rule>,
  /** Single values that belong to nothing else. */
  app: {} as Record<string, Rule>,
} as const;

export type RowType = keyof typeof SCHEMA;

/**
 * Here every field is a cell, listed or not. Everywhere else a field without a line is not
 * written: the app also puts helpers into its state (`subTasks` on an archived task), and
 * writing one brought back a subtask that had been deleted elsewhere. A cell this version
 * does not know came from a newer one: it stays in the row, untouched.
 */
export const OPEN: ReadonlySet<RowType> = new Set(['config', 'provider', 'app']);

/** Where the 19 parts of the app state go, and what is beside the entries in each. */
export const PARTS = {
  task: {
    rows: 'task, dismissed',
    beside: {
      ids: 'derived',
      entities: 'derived',
      currentTaskId: 'device',
      selectedTaskId: 'device',
      taskDetailTargetPanel: 'device',
      lastCurrentTaskId: 'device',
      isDataLoaded: 'device',
      dismissedCalendarAutoImportEventIdsByProvider: 'own rule',
    } satisfies Rules<TaskState>,
  },
  archiveYoung: {
    rows: 'task, tt',
    beside: {
      task: 'derived',
      timeTracking: 'derived',
      lastTimeTrackingFlush: 'device',
    } satisfies Rules<ArchiveModel>,
  },
  archiveOld: { rows: 'task, tt' },
  project: { rows: 'project' },
  tag: { rows: 'tag' },
  note: {
    rows: 'note',
    beside: {
      ids: 'derived',
      entities: 'derived',
      todayOrder: 'derived',
    } satisfies Rules<NoteState>,
  },
  simpleCounter: { rows: 'habit' },
  taskRepeatCfg: { rows: 'repeat' },
  section: { rows: 'section' },
  boards: { rows: 'board, panel' },
  menuTree: { rows: 'folder' },
  metric: { rows: 'metric' },
  planner: {
    rows: 'app',
    beside: {
      days: 'derived',
      addPlannedTasksDialogLastShown: 'cell',
    } satisfies Rules<PlannerState>,
  },
  globalConfig: {
    rows: 'config',
    beside: {
      appFeatures: 'cell',
      localization: 'cell',
      misc: 'cell',
      tasks: 'cell',
      shortSyntax: 'cell',
      evaluation: 'cell',
      idle: 'cell',
      takeABreak: 'cell',
      pomodoro: 'cell',
      flowtime: 'cell',
      keyboard: 'cell',
      localBackup: 'cell',
      sound: 'cell',
      timeTracking: 'cell',
      reminder: 'cell',
      schedule: 'cell',
      dominaMode: 'cell',
      focusMode: 'cell',
      clipboardImages: 'cell',
      sync: 'cell',
      dailySummaryNote: 'cell',
    } satisfies Rules<GlobalConfigState>,
  },
  issueProvider: { rows: 'provider' },
  pluginUserData: { rows: 'pluginData' },
  pluginMetadata: { rows: 'plugin' },
  timeTracking: { rows: 'tt' },
  // Nothing has written it for a long time; reminders sit on the tasks.
  reminders: { rows: 'none, always empty' },
} as const satisfies Record<keyof AppStateSnapshot, { rows: string; beside?: object }>;

import { PluginTaskRepeatCfgSchedule } from '@super-productivity/plugin-api';

/**
 * Normalized intermediate shape between the Microsoft Graph To Do payload and
 * the Super Productivity import plan. Everything lossy is flagged per task so
 * the preview/summary UI can honestly report what will be / was dropped.
 */

export interface MsTodoList {
  extId: string;
  title: string;
  /** the built-in "Tasks" list */
  isDefault: boolean;
  /** the built-in "Flagged email" list — unchecked in the preview by default */
  isFlaggedEmails: boolean;
  /** number of imported values shortened to the parser's safe limits */
  truncatedFieldCount?: number;
}

export interface MsTodoTask {
  extId: string;
  projectExtId: string;
  /** null = task; set = a step (checklist item) imported as sub-task */
  parentExtId: string | null;
  title: string;
  notes: string;
  /** checked steps, and completed tasks when those are imported */
  isDone: boolean;
  /** when a completed task or a checked step was completed (ms) */
  doneOn?: number;
  /** when the task or step was created in To Do (ms) */
  createdOn?: number;
  /** To Do categories plus the hashtags of the title: both become tags */
  categories: string[];
  /** importance `high` (the star) */
  isImportant: boolean;
  /** YYYY-MM-DD; MS To Do due dates have no time */
  dueDay: string | null;
  isRecurring: boolean;
  /**
   * The recurrence as a repeat schedule, when it maps exactly. `notes` then
   * leaves the rule out; `notesWithRule` keeps it for when the repeat cannot
   * be set up.
   */
  repeat: { schedule: PluginTaskRepeatCfgSchedule; notesWithRule: string } | null;
  /** the task has a reminder in To Do, imported or not */
  hasReminder: boolean;
  /**
   * The reminder as a timestamp (ms), when it can be imported: in the future,
   * on a task that does not repeat, and on the due day (or without one). Super
   * Productivity schedules the task at this time and reminds then.
   */
  remindAt: number | null;
  hasAttachments: boolean;
  /** file names, when they could be read; the files themselves are not imported */
  attachmentNames?: string[];
  /** number of imported values shortened to the parser's safe limits */
  truncatedFieldCount?: number;
}

export interface MsTodoImportModel {
  projects: MsTodoList[];
  /** completed tasks were loaded and are part of `tasks` */
  isIncludeCompleted?: boolean;
  /** Microsoft refused the request for every list: some may be missing (#12506) */
  isMaybeMissingLists?: boolean;
  /**
   * In final creation order: per list, tasks each immediately followed by
   * their steps — a parent always precedes its children.
   */
  tasks: MsTodoTask[];
}

import { inject, Injectable } from '@angular/core';
import {
  AssistantCopy,
  AssistantEntry,
  AssistantLists,
  AssistantTask,
  pickFilled,
  printOfEntry,
} from '@sp/sync-core';
import { firstValueFrom } from 'rxjs';
import { DateService } from '../../../core/date/date.service';
import { StateSnapshotService } from '../../../op-log/backup/state-snapshot.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { Task } from '../task.model';
import { AssistantGuardService } from './assistant-guard.service';

/** What an assistant may see of a task. A new field stays out until it is added here. */
const TASK_FIELDS = [
  'title',
  'notes',
  'isDone',
  'doneOn',
  'projectId',
  'tagIds',
  'parentId',
  'subTaskIds',
  'dueDay',
  'dueWithTime',
  'deadlineDay',
  'deadlineWithTime',
  'timeEstimate',
  'timeSpent',
  'timeSpentOnDay',
  'created',
  'repeatCfgId',
] as const;
/** Not for the assistant, but a change of them counts as a change of the task. */
const OTHER_FIELDS = ['attachments', 'remindAt', 'reminderId', 'deadlineRemindAt'];
const NO_OTHERS = printOfEntry({});
const PRIORITIES = [undefined, 'low', 'medium', 'high'];
const UPCOMING_DAYS = 14;

export const toAssistantTask = (task: Partial<Task>, fixed?: string): AssistantTask => {
  const t = task as AssistantEntry;
  const others = printOfEntry(pickFilled(t, OTHER_FIELDS));
  return {
    id: t['id'] as string,
    ...pickFilled(t, TASK_FIELDS),
    ...(t['priority'] ? { priority: PRIORITIES[t['priority'] as number] } : {}),
    ...(others === NO_OTHERS ? {} : { others }),
    ...(fixed ? { fixed } : {}),
  };
};

/** What was sent before: each entry as text, by list and id. */
export type Sent = Record<keyof AssistantLists, Map<string, string>> & {
  upcoming: string;
};

/** Makes the copy that assistants read, by the app's own rules. */
@Injectable({ providedIn: 'root' })
export class AssistantCopyService {
  private _state = inject(StateSnapshotService);
  private _repeat = inject(TaskRepeatCfgService);
  private _dates = inject(DateService);
  private _guard = inject(AssistantGuardService);
  private _config = inject(GlobalConfigService);
  private _upcoming: { key: unknown; day: string; tasks: AssistantTask[] } | null = null;

  async build(): Promise<AssistantCopy & AssistantLists> {
    const s = this._state.getStateSnapshot();
    const all = <T>(slice: unknown): T[] =>
      Object.values((slice as { entities: Record<string, T> }).entities);
    const linkedTags = this._guard.linkedTagIds();
    const fixed = (reason: string | undefined): AssistantEntry =>
      reason ? { fixed: reason } : {};
    return {
      v: 1,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      startOfNextDayDiffMs: this._dates.getStartOfNextDayDiffMs(),
      at: Date.now(),
      noTime: this._guard.noTime,
      noDay: this._guard.noDay,
      noTitle: this._guard.noTitle,
      plansTracked: !!this._config.tasks()?.isAutoAddWorkedOnToToday,
      upcoming: await this._getUpcoming(s.taskRepeatCfg),
      tasks: all<Task>(s.task).map((t) => toAssistantTask(t, this._guard.whyFixed(t))),
      projects: all<AssistantEntry>(s.project).map((p) => ({
        ...pickFilled(p, ['id', 'title', 'isArchived', 'isHiddenFromMenu']),
        ...fixed(this._guard.whyProjectFixed(p['id'] as string)),
      })),
      tags: all<AssistantEntry>(s.tag).map((t) => ({
        ...pickFilled(t, ['id', 'title']),
        ...fixed(linkedTags.has(t['id'] as string) ? this._guard.tagReason : undefined),
      })),
      notes: all<AssistantEntry>(s.note).map((n) =>
        pickFilled(n, ['id', 'content', 'projectId', 'isPinnedToToday']),
      ),
      repeating: all<AssistantEntry>(s.taskRepeatCfg).map((c) =>
        pickFilled(
          c,
          Object.keys(c).filter((k) => !/^(lastTaskCreation|attachments)/.test(k)),
        ),
      ),
    };
  }

  async archives(): Promise<Record<string, AssistantTask[]>> {
    const { archiveYoung, archiveOld } = await this._state.getStateSnapshotAsync();
    const list = (archive: unknown): AssistantTask[] => {
      const all = (archive as { task: { entities: Record<string, Task> } }).task.entities;
      return Object.values(all)
        .map((t) => toAssistantTask(t, this._guard.whyFixed(t, all)))
        .sort((a, b) => (a.id < b.id ? -1 : 1));
    };
    return { archiveYoung: list(archiveYoung), archiveOld: list(archiveOld) };
  }

  /** Without it, an assistant that asks in the morning would not see the day's repeating tasks. */
  private async _getUpcoming(key: unknown): Promise<AssistantTask[]> {
    const day = this._dates.todayStr();
    const known = this._upcoming;
    if (known && known.key === key && known.day === day) return known.tasks;
    const found = new Map<string, AssistantTask>();
    const today = this._dates.getLogicalTodayDate().getTime();
    for (let i = 0; i <= UPCOMING_DAYS; i++) {
      const at = new Date(today).setDate(new Date(today).getDate() + i);
      const cfgs = await firstValueFrom(
        this._repeat.getAllUnprocessedRepeatableTasks$(at),
      );
      for (const cfg of cfgs)
        for (const action of await this._repeat._getActionsForTaskRepeatCfg(cfg, at)) {
          if (action.type !== TaskSharedActions.addTask.type) continue;
          const { task } = action as ReturnType<typeof TaskSharedActions.addTask>;
          if (task.dueDay !== getDbDateStr(at)) continue;
          const reason =
            this._guard.whyFixed(task) ?? this._guard.whyProjectFixed(task.projectId);
          found.set(task.id, toAssistantTask({ ...task, created: undefined }, reason));
        }
    }
    const tasks = [...found.values()];
    this._upcoming = { key, day, tasks };
    return tasks;
  }
}

const LISTS = ['tasks', 'projects', 'tags', 'notes', 'repeating'] as const;

/** Only what differs from what was sent before, or everything. And what to remember of it. */
export const partOf = (
  copy: AssistantCopy & AssistantLists,
  before: Sent | null,
): { part: AssistantCopy; sent: Sent } => {
  const part: AssistantCopy = { ...copy };
  const sent = { upcoming: JSON.stringify(copy.upcoming) } as Sent;
  const gone: NonNullable<AssistantCopy['gone']> = {};
  if (before?.upcoming === sent.upcoming) delete part.upcoming;
  for (const name of LISTS) {
    const now = new Map<string, string>();
    for (const e of copy[name]) now.set(e['id'] as string, JSON.stringify(e));
    sent[name] = now;
    if (!before) continue;
    const changed = (copy[name] as AssistantEntry[]).filter(
      (e) => before[name].get(e['id'] as string) !== now.get(e['id'] as string),
    );
    const missing = [...before[name].keys()].filter((id) => !now.has(id));
    if (changed.length) part[name] = changed as AssistantTask[];
    else delete part[name];
    if (missing.length) gone[name] = missing;
  }
  if (Object.keys(gone).length) part.gone = gone;
  return { part, sent };
};

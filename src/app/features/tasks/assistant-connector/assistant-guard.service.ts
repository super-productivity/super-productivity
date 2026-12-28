import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { PLAINSPACE_TYPE } from '../../issue/issue.const';
import { IssueProvider } from '../../issue/issue.model';
import { selectEnabledIssueProviders } from '../../issue/store/issue-provider.selectors';
import { selectCurrentTaskId, selectTaskEntities } from '../store/task.selectors';
import { Task } from '../task.model';

const LINKED = 'It is linked to an issue, and changes go to where others may read them.';
const IN_CALENDAR = 'It is shown in a calendar, and changes go there.';
const SHARED = 'What is in it goes to an issue tracker or a shared space.';
const TAG_LINKED = 'A task that is linked to an issue has it, and tags go there, too.';
const NO_TIME =
  'Tasks with a time go into a calendar, so only the person can plan a time.';
const NO_TITLE =
  'Tracked time goes into a calendar under the title, so only the person can change it.';
const NO_DAY = 'Planned tasks go into a calendar, so only the person can plan them.';

/**
 * What an assistant must not touch. Nothing it does may carry text out of the account: a misled
 * one could copy private notes into a public issue or a shared calendar. The reasons travel in
 * the copy, so that the assistant hears them at once, and are checked again before each change.
 */
@Injectable({ providedIn: 'root' })
export class AssistantGuardService {
  private readonly _store = inject(Store);
  private readonly _providers = this._store.selectSignal(selectEnabledIssueProviders);
  private readonly _tasks = this._store.selectSignal(selectTaskEntities);
  private readonly _currentTaskId = this._store.selectSignal(selectCurrentTaskId);

  /** `all`: where its family is, for tasks of the archive. */
  whyFixed(
    task: Task,
    all: Record<string, Task | undefined> = this._tasks(),
  ): string | undefined {
    const parent = task.parentId ? all[task.parentId] : undefined;
    const family = [task, parent, ...task.subTaskIds.map((id) => all[id])];
    // The worklog of an issue takes over the titles of subtasks, too.
    if (family.some((t) => !!t?.issueId)) return LINKED;
    // A tracked session is written under the task's title when it ends.
    const isLogged =
      task.id === this._currentTaskId() && this._hasOption('isLogWorkSessions');
    return isLogged || (this.noTime && task.dueWithTime) || (this.noDay && task.dueDay)
      ? IN_CALENDAR
      : undefined;
  }

  /** New tasks of the project are created elsewhere, with the title they have then. */
  whyProjectFixed(projectId: string | null | undefined): string | undefined {
    return !!projectId &&
      this._providers().some(
        (p) =>
          p.defaultProjectId === projectId &&
          (p.issueProviderKey === PLAINSPACE_TYPE || hasOption(p, 'isAutoCreateIssues')),
      )
      ? SHARED
      : undefined;
  }

  /** Ids of all tags that linked tasks have. */
  linkedTagIds(): Set<string> {
    return new Set(
      Object.values(this._tasks()).flatMap((t) => (t?.issueId ? t.tagIds : [])),
    );
  }
  readonly tagReason = TAG_LINKED;

  get noTime(): string {
    return this._hasOption('isAutoTimeBlock') ? NO_TIME : '';
  }
  get noDay(): string {
    return this.noTime && this._hasOption('isAutoTimeBlockAllDay') ? NO_DAY : '';
  }

  /** Another device may be tracking the task right now, which this one can't know. */
  get noTitle(): string {
    return this._hasOption('isLogWorkSessions') ? NO_TITLE : '';
  }

  /** Whether an enabled calendar plugin has the option on, even one not loaded yet. */
  private _hasOption(key: string): boolean {
    return this._providers().some((p) => hasOption(p, key));
  }
}

const hasOption = (
  provider: IssueProvider & { pluginConfig?: Record<string, unknown> },
  key: string,
): boolean => !!provider.pluginConfig?.[key];

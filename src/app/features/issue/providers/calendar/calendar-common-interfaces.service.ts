import { inject, Injectable } from '@angular/core';
import { firstValueFrom, Observable, of } from 'rxjs';
import { Task, TaskCopy } from '../../../tasks/task.model';
import { BaseIssueProviderService } from '../../base/base-issue-provider.service';
import {
  IssueData,
  IssueDataReduced,
  IssueProviderCalendar,
  SearchResultItem,
} from '../../issue.model';
import { CalendarIntegrationService } from '../../../calendar-integration/calendar-integration.service';
import { first, map, switchMap } from 'rxjs/operators';
import { matchesAnyCalendarEventId } from '../../../calendar-integration/get-calendar-event-id-candidates';
import { ICalIssueReduced } from './calendar.model';
import { ICAL_TYPE } from '../../issue.const';
import { getDbDateStr } from '../../../../util/get-db-date-str';
import { CALENDAR_POLL_INTERVAL } from './calendar.const';
import { passesCalendarEventRegexFilter } from '../../../calendar-integration/calendar-event-regex-filter';
import { isCalendarProviderDisabledOnCurrentPlatform } from './is-calendar-provider-disabled-on-current-platform.util';

/**
 * The due fields a poll has to write; empty when the task already follows the
 * event, or every poll would write the same update again.
 *
 * An all-day event has no time of its own, so a task time on one of the event's
 * days is kept. Nothing stored tells a time the user set from one left over from
 * when the event was timed. On any other day the time goes, with null: undefined
 * is dropped from the op and would not replay on other devices (#9776).
 */
const getDueChanges = (calEv: ICalIssueReduced, task: Task): Partial<Task> => {
  if (!calEv.isAllDay) {
    return task.dueWithTime === calEv.start && !task.dueDay
      ? {}
      : { dueWithTime: calEv.start };
  }
  const firstDay = getDbDateStr(calEv.start);
  if (typeof task.dueWithTime !== 'number') {
    return task.dueDay === firstDay ? {} : { dueDay: firstDay };
  }
  // The end is exclusive: midnight after the last day.
  const lastDay = getDbDateStr(calEv.start + Math.max(calEv.duration - 1, 0));
  const taskDay = getDbDateStr(task.dueWithTime);
  return firstDay <= taskDay && taskDay <= lastDay
    ? {}
    : { dueDay: firstDay, dueWithTime: null };
};
/**
 * Deadline equivalent of getDueChanges: return only the deadline fields a poll
 * needs to write, or an empty object when the task already follows the event.
 *
 * Timed events use their start as the deadline time. All-day events use their
 * first day, preserving an existing time within the event's days because we
 * cannot distinguish a user-set time from one left over when the event was
 * timed. Otherwise, clear the time with null: undefined is dropped from the op
 * and would not replay on other devices (#9776).
 */
const getDeadlineChanges = (calEv: ICalIssueReduced, task: Task): Partial<Task> => {
  if (!calEv.isAllDay) {
    return task.deadlineWithTime === calEv.start && !task.deadlineDay
      ? {}
      : { deadlineWithTime: calEv.start };
  }
  const firstDay = getDbDateStr(calEv.start);
  if (typeof task.deadlineWithTime !== 'number') {
    return task.deadlineDay === firstDay ? {} : { deadlineDay: firstDay };
  }
  // The end is exclusive: midnight after the last day.
  const lastDay = getDbDateStr(calEv.start + Math.max(calEv.duration - 1, 0));
  const taskDay = getDbDateStr(task.deadlineWithTime);
  return firstDay <= taskDay && taskDay <= lastDay
    ? {}
    : { deadlineDay: firstDay, deadlineWithTime: null };
};

@Injectable({
  providedIn: 'root',
})
export class CalendarCommonInterfacesService extends BaseIssueProviderService<IssueProviderCalendar> {
  private _calendarIntegrationService = inject(CalendarIntegrationService);

  readonly providerKey = 'ICAL' as const;
  readonly pollInterval: number = CALENDAR_POLL_INTERVAL;

  isEnabled(cfg: IssueProviderCalendar): boolean {
    return (
      cfg.isEnabled &&
      cfg.icalUrl?.length > 0 &&
      !isCalendarProviderDisabledOnCurrentPlatform(cfg)
    );
  }

  // Uses CalendarIntegrationService for connection testing
  testConnection(cfg: IssueProviderCalendar): Promise<boolean> {
    return this._calendarIntegrationService.testConnection(cfg);
  }

  issueLink(_issueId: number, _issueProviderId: string): Promise<string> {
    return Promise.resolve('NONE');
  }

  // Calendar events aren't fetched by ID
  override getById(_id: number, _issueProviderId: string): Promise<IssueData | null> {
    return Promise.resolve(null);
  }

  getAddTaskData(
    calEv: ICalIssueReduced,
  ): Partial<Readonly<TaskCopy>> & { title: string } {
    return this._getAddTaskData(calEv, false);
  }

  // Called with the provider cfg by IssueService.addTaskFromIssue, which covers
  // search, banner and auto-import adds; the deadline option is only reachable
  // through it (#10719).
  getAddTaskDataForCfg(
    calEv: ICalIssueReduced,
    cfg: IssueProviderCalendar,
  ): Partial<Readonly<TaskCopy>> & { title: string } {
    return this._getAddTaskData(calEv, !!cfg.isImportEventStartAsDeadline);
  }

  private _getAddTaskData(
    calEv: ICalIssueReduced,
    isImportAsDeadline: boolean,
  ): Partial<Readonly<TaskCopy>> & { title: string } {
    let dateFields: {
      dueDay?: string;
      dueWithTime?: number;
      deadlineDay?: string;
      deadlineWithTime?: number;
    };
    if (calEv.isAllDay) {
      dateFields = isImportAsDeadline
        ? { deadlineDay: getDbDateStr(calEv.start) }
        : { dueDay: getDbDateStr(calEv.start) };
    } else {
      dateFields = isImportAsDeadline
        ? { deadlineWithTime: calEv.start }
        : { dueWithTime: calEv.start };
    }

    return {
      title: calEv.title,
      issueId: calEv.id,
      issueProviderId: calEv.calProviderId,
      issueType: 'ICAL',
      timeEstimate: calEv.duration,
      notes: calEv.description || '',
      issueWasUpdated: false,
      issueLastUpdated: new Date().getTime(),
      ...dateFields,
    };
  }

  // Searches calendar events by title match
  override async searchIssues(
    query: string,
    issueProviderId: string,
  ): Promise<SearchResultItem[]> {
    const result = await firstValueFrom(
      this._getCfgOnce$(issueProviderId).pipe(
        switchMap((cfg) =>
          this._calendarIntegrationService.requestEventsForSchedule$(cfg, true).pipe(
            map((calEvents) =>
              calEvents
                .filter((calEvent) =>
                  passesCalendarEventRegexFilter(
                    calEvent,
                    cfg.filterIncludeRegex,
                    cfg.filterExcludeRegex,
                  ),
                )
                .filter((calEvent) =>
                  calEvent.title.toLowerCase().includes(query.toLowerCase()),
                )
                .map((calEvent) => ({
                  title: calEvent.title,
                  issueType: ICAL_TYPE,
                  issueData: calEvent,
                })),
            ),
          ),
        ),
      ),
    );
    return result ?? [];
  }

  // Delegates to getFreshDataForIssueTasks for single-task refresh
  override async getFreshDataForIssueTask(task: Task): Promise<{
    taskChanges: Partial<Task>;
    issue: IssueData;
    issueTitle: string;
  } | null> {
    const results = await this.getFreshDataForIssueTasks([task]);
    if (!results.length) return null;
    return {
      taskChanges: results[0].taskChanges,
      issue: results[0].issue,
      issueTitle: (results[0].issue as unknown as ICalIssueReduced).title,
    };
  }

  // Compares event fields (time, title, duration) instead of timestamps
  override async getFreshDataForIssueTasks(tasks: Task[]): Promise<
    {
      task: Readonly<Task>;
      taskChanges: Partial<Readonly<Task>>;
      issue: IssueData;
    }[]
  > {
    const tasksByProvider = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.issueProviderId || !task.issueId) continue;
      const existing = tasksByProvider.get(task.issueProviderId) || [];
      existing.push(task);
      tasksByProvider.set(task.issueProviderId, existing);
    }

    const results: {
      task: Readonly<Task>;
      taskChanges: Partial<Readonly<Task>>;
      issue: IssueData;
    }[] = [];

    for (const [providerId, providerTasks] of tasksByProvider) {
      const cfg = await firstValueFrom(this._getCfgOnce$(providerId).pipe(first()));
      if (!cfg) continue;

      const events = await firstValueFrom(
        this._calendarIntegrationService
          .requestEventsForSchedule$(cfg, false)
          .pipe(first()),
      );
      if (!events?.length) continue;

      for (const task of providerTasks) {
        const matchingEvent = events.find((ev) =>
          matchesAnyCalendarEventId(ev, [task.issueId as string]),
        );
        if (!matchingEvent) continue;

        // Feed descriptions seed new tasks; existing notes belong to the user.
        // A title/time update must not replace their meeting notes.
        const isImportAsDeadline = !!cfg.isImportEventStartAsDeadline;
        const taskData = { ...this._getAddTaskData(matchingEvent, isImportAsDeadline) };
        const dateChanges = isImportAsDeadline
          ? getDeadlineChanges(matchingEvent, task)
          : getDueChanges(matchingEvent, task);
        delete taskData.notes;
        delete taskData.dueDay;
        delete taskData.dueWithTime;
        delete taskData.deadlineDay;
        delete taskData.deadlineWithTime;
        const hasChanges =
          Object.keys(dateChanges).length > 0 ||
          taskData.title !== task.title ||
          taskData.timeEstimate !== task.timeEstimate;

        if (hasChanges) {
          results.push({
            task,
            taskChanges: { ...taskData, ...dateChanges, issueWasUpdated: true },
            issue: matchingEvent as unknown as IssueData,
          });
        }
      }
    }

    return results;
  }

  async getNewIssuesToAddToBacklog(
    _issueProviderId: string,
    _allExistingIssueIds: number[],
  ): Promise<IssueDataReduced[]> {
    return [];
  }

  // Not used since getById, searchIssues, getFreshData* are all overridden
  protected _apiGetById$(
    _id: string | number,
    _cfg: IssueProviderCalendar,
  ): Observable<IssueData | null> {
    return of(null);
  }

  protected _apiSearchIssues$(
    _searchTerm: string,
    _cfg: IssueProviderCalendar,
  ): Observable<SearchResultItem[]> {
    return of([]);
  }

  protected _formatIssueTitleForSnack(issue: IssueData): string {
    return (issue as unknown as ICalIssueReduced).title;
  }

  // Calendar compares event fields directly, not timestamps.
  // Safe: both getFreshDataForIssueTask and getFreshDataForIssueTasks are overridden,
  // which are the only callers of _getIssueLastUpdated.
  protected _getIssueLastUpdated(_issue: IssueData): number {
    return 0;
  }
}

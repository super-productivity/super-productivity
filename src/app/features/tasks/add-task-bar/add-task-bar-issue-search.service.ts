import { inject, Injectable, WritableSignal } from '@angular/core';
import { combineLatest, forkJoin, from, Observable, of, timer } from 'rxjs';
import {
  catchError,
  first,
  map,
  switchMap,
  take,
  tap,
  withLatestFrom,
} from 'rxjs/operators';
import { Store } from '@ngrx/store';
import { TaskService } from '../task.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { TagService } from '../../tag/tag.service';
import { ProjectService } from '../../project/project.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { Project } from '../../project/project.model';
import { WorkContextType } from '../../work-context/work-context.model';
import { Task } from '../task.model';
import { AddTaskSuggestion } from './add-task-suggestions.model';
import { AddedIssueTask, getIssueImportKey } from '../../issue/issue.model';
import { IssueService } from '../../issue/issue.service';
import { assertTruthy } from '../../../util/assert-truthy';
import { TaskLog } from '../../../core/log';
import { selectMainTasksWithoutProject } from '../store/task.selectors';

@Injectable({
  providedIn: 'root',
})
export class AddTaskBarIssueSearchService {
  private _taskService = inject(TaskService);
  private _workContextService = inject(WorkContextService);
  private _tagService = inject(TagService);
  private _projectService = inject(ProjectService);
  private _globalConfigService = inject(GlobalConfigService);
  private _issueService = inject(IssueService);
  private _store = inject(Store);

  getFilteredIssueSuggestions$(
    inputText$: Observable<string>,
    isSearchIssueProviders$: Observable<boolean>,
    isLoading: WritableSignal<boolean>,
  ): Observable<AddTaskSuggestion[]> {
    return inputText$.pipe(
      tap(() => {
        isLoading.set(false);
      }),
      // Debounce inside switchMap so a keystroke also cancels a search still in
      // flight: a slow result for an older term can never land on newer input.
      switchMap((searchTerm) =>
        timer(300).pipe(
          tap(() => {
            isLoading.set(true);
          }),
          withLatestFrom(this._workContextService.activeWorkContextTypeAndId$),
          switchMap(([, { activeType, activeId }]) =>
            isSearchIssueProviders$.pipe(
              switchMap((isSearchMode) => {
                if (!isSearchMode) {
                  // When search mode is OFF, don't search anything
                  return of([]);
                }

                if (!searchTerm?.length) {
                  return of([]);
                }

                // When search mode is ON, search both existing tasks and issues
                const tasksSearch$ =
                  activeType === WorkContextType.PROJECT
                    ? this._searchForProject$(searchTerm, activeId)
                    : this._searchForTag$(searchTerm, activeId);

                const issueSearch$ = this._issueService
                  .searchAllEnabledIssueProviders$(searchTerm)
                  .pipe(
                    map((issueSuggestions) =>
                      issueSuggestions.map(
                        (issueSuggestion) =>
                          ({
                            title: issueSuggestion.title,
                            titleHighlighted: issueSuggestion.titleHighlighted,
                            issueData: issueSuggestion.issueData,
                            issueType: issueSuggestion.issueType,
                            issueProviderId: issueSuggestion.issueProviderId,
                          }) as AddTaskSuggestion,
                      ),
                    ),
                    catchError((err) => {
                      TaskLog.warn('Issue provider search failed', err);
                      return of([]);
                    }),
                  );

                return combineLatest([tasksSearch$, issueSearch$]).pipe(
                  map(([tasks, issues]) => [...tasks, ...issues]),
                );
              }),
            ),
          ),
        ),
      ),
      tap(() => {
        isLoading.set(false);
      }),
      // Local tasks precede provider results. Keep the task when both match.
      map((items: AddTaskSuggestion[]) => {
        const imported = new Set<string>();
        return items.filter(({ issueProviderId, taskIssueId, issueData }) => {
          if (!issueProviderId) return true;
          if (taskIssueId) imported.add(getIssueImportKey(issueProviderId, taskIssueId));
          return (
            !issueData || !imported.has(getIssueImportKey(issueProviderId, issueData.id))
          );
        });
      }),
    );
  }

  async addTaskFromExistingTaskOrIssue(
    item: AddTaskSuggestion,
    isAddToBacklog: boolean,
  ): Promise<AddedIssueTask | undefined> {
    if (!item.issueType || !item.issueData) {
      throw new Error('No issueData');
    }
    return this._issueService.addOrReuseTaskFromIssue({
      issueProviderKey: item.issueType,
      issueProviderId: assertTruthy(item.issueProviderId),
      issueDataReduced: item.issueData,
      isAddToBacklog,
    });
  }

  private _searchForProject$(
    searchTerm: string,
    projectId: string,
  ): Observable<AddTaskSuggestion[]> {
    if (searchTerm && searchTerm.length > 0) {
      const backlog$ = this._workContextService.backlogTasks$.pipe(
        map((tasks) =>
          tasks
            .filter((task) => this._filterBacklog(searchTerm, task))
            .map((task) => ({
              title: task.title,
              taskId: task.id,
              projectId,
              taskIssueId: task.issueId || undefined,
              issueProviderId: task.issueProviderId,
              issueType: task.issueType || undefined,
            })),
        ),
      );
      const otherProjects$ = this._searchOtherContext$(
        searchTerm,
        this._store.select(selectMainTasksWithoutProject, { projectId }),
      );
      return combineLatest([backlog$, otherProjects$]).pipe(
        map(([backlog, other]) => [...backlog, ...other]),
      );
    } else {
      return of([]);
    }
  }

  private _searchForTag$(
    searchTerm: string,
    currentTagId: string,
  ): Observable<AddTaskSuggestion[]> {
    if (searchTerm && searchTerm.length > 0) {
      return this._searchOtherContext$(
        searchTerm,
        this._taskService.getAllParentWithoutTag$(currentTagId),
      );
    } else {
      return of([]);
    }
  }

  private _searchOtherContext$(
    searchTerm: string,
    tasks$: Observable<Task[]>,
  ): Observable<AddTaskSuggestion[]> {
    return tasks$.pipe(
      take(1),
      map((tasks) =>
        tasks
          .filter((task) => this._filterBacklog(searchTerm, task))
          .map((task) => ({
            title: task.title,
            taskId: task.id,
            taskIssueId: task.issueId || undefined,
            issueProviderId: task.issueProviderId,
            issueType: task.issueType || undefined,
            projectId: task.projectId,
            isFromOtherContextAndTagOnlySearch: true,
            tagIds: task.tagIds,
          })),
      ),
      switchMap((tasks) =>
        !!tasks.length
          ? forkJoin(
              tasks.map((task) => {
                return from(this._getCtxForTaskSuggestion(task)).pipe(
                  first(),
                  map((ctx) => ({
                    ...task,
                    ctx: ctx
                      ? {
                          ...ctx,
                          icon: ctx.icon || null,
                        }
                      : undefined,
                  })),
                );
              }),
            )
          : of([]),
      ),
    );
  }

  // Literal, not String.match: "c++" or "(" are no valid regex, and the
  // thrown error carried the typed text into the exportable log
  private _filterBacklog(searchText: string, task: Task): boolean {
    return !!task.title?.toLowerCase().includes(searchText.toLowerCase());
  }

  private async _getCtxForTaskSuggestion({
    projectId,
  }: AddTaskSuggestion): Promise<Project | undefined> {
    return await this._projectService.getByIdOnce$(projectId).toPromise();
  }
}

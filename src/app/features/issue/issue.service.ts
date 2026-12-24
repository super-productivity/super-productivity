import { inject, Injectable } from '@angular/core';
import { unique } from '../../util/unique';
import { generateCalendarTaskId } from '../calendar-integration/generate-calendar-task-id';
import { generatePlainspaceTaskId } from './providers/plainspace/generate-plainspace-task-id';
import {
  AddedIssueTask,
  BuiltInIssueProviderKey,
  IssueData,
  IssueDataReduced,
  IssueIntegrationCfg,
  IssueProvider,
  IssueProviderKey,
  SearchResultItem,
  SearchResultItemWithProviderId,
} from './issue.model';
import { TaskAttachment } from '../tasks/task-attachment/task-attachment.model';
import { firstValueFrom, forkJoin, from, merge, Observable, of, Subject } from 'rxjs';
import {
  ICAL_TYPE,
  ISSUE_PROVIDER_HUMANIZED,
  ISSUE_PROVIDER_ICON_MAP,
  ISSUE_STR_MAP,
  DEFAULT_ISSUE_STRS,
  JIRA_TYPE,
  PLAINSPACE_TYPE,
} from './issue.const';
import { TaskService } from '../tasks/task.service';
import { TaskSchedulingService } from '../tasks/task-scheduling.service';
import { TaskArchiveOrchestratorService } from '../tasks/task-archive-orchestrator.service';
import { IssueTask, Task, TaskCopy } from '../tasks/task.model';
import { GlobalConfigService } from '../config/global-config.service';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { withRemindAtForDueChange } from '../tasks/util/with-remind-at-for-due-change';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { IssueServiceInterface } from './issue-service-interface';
import { JiraCommonInterfacesService } from './providers/jira/jira-common-interfaces.service';
// Trello is now a plugin — no built-in service needed
import { catchError, map, switchMap } from 'rxjs/operators';
import { IssueLog } from '../../core/log';
// GitLab is now a plugin — no built-in service needed
// Gitea is now a plugin — no built-in service needed
// Redmine is now a plugin — no built-in service needed
// Linear is now a plugin — no built-in service needed
// ClickUp is now a plugin — no built-in service needed
// Azure DevOps is now a plugin — no built-in service needed
// Nextcloud Deck is now a plugin — no built-in service needed
// OpenProject is now a plugin — no built-in service needed
import { PlainspaceCommonInterfacesService } from './providers/plainspace/plainspace-common-interfaces.service';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { TranslateService } from '@ngx-translate/core';
import { CalendarCommonInterfacesService } from './providers/calendar/calendar-common-interfaces.service';
import { ICalIssueReduced } from './providers/calendar/calendar.model';
import { WorkContextType } from '../work-context/work-context.model';
import { WorkContextService } from '../work-context/work-context.service';
import { ProjectService } from '../project/project.service';
import { _MISSING_PROJECT_ } from '../project/project.const';
import { IssueProviderService } from './issue-provider.service';
import { PendingRemoteIssueDeleteService } from './two-way-sync/pending-remote-issue-delete.service';
import { CalendarIntegrationService } from '../calendar-integration/calendar-integration.service';
import { getCalendarEventIdCandidates } from '../calendar-integration/get-calendar-event-id-candidates';
import { Store } from '@ngrx/store';
import { selectEnabledIssueProviders } from './store/issue-provider.selectors';
import { getErrorTxt } from '../../util/get-error-text';
import { DateService } from '../../core/date/date.service';
import { TODAY_TAG } from '../tag/tag.const';
import typia from 'typia';
import { GlobalProgressBarService } from '../../core-ui/global-progress-bar/global-progress-bar.service';
import { NavigateToTaskService } from '../../core-ui/navigate-to-task/navigate-to-task.service';
import { PluginIssueProviderAdapterService } from '../../plugins/issue-provider/plugin-issue-provider-adapter.service';
import { PluginIssueProviderRegistryService } from '../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { PlainspaceIssue } from './providers/plainspace/plainspace-issue.model';

/**
 * Plainspace reuses one issue id per series (#10074). Completion advances the
 * schedule but leaves the item done until the next occurrence's day begins.
 * By then its task may be archived: update polling cannot see it and import
 * dedup blocks it. Restore that task once the server reopens the issue.
 * Other providers and non-recurring issues keep the usual archive dedup.
 */
const isIssueAwaitingNextOccurrence = (
  issueProviderKey: IssueProviderKey,
  issue: IssueDataReduced,
): boolean =>
  issueProviderKey === PLAINSPACE_TYPE &&
  !!(issue as PlainspaceIssue).isRecurring &&
  !(issue as PlainspaceIssue).isDone;

interface AddTaskFromIssueOptions {
  issueDataReduced: IssueDataReduced;
  issueProviderId: string;
  issueProviderKey: IssueProviderKey;
  additional?: Partial<Task>;
  isAddToBacklog?: boolean;
  isForceDefaultProject?: boolean;
  // Automatic (non-user-initiated) import — a background backlog poll or
  // calendar auto-import. Such imports fire regardless of what the user is
  // viewing, so they must not inherit the active context's tag (#8673).
  isAutoImport?: boolean;
}

// Bounds for a plugin's own poll interval: setInterval overflows above 2^31-1 ms
// and then fires in a tight loop; one day is the most any provider asks for.
const MIN_POLL_INTERVAL_MS = 60 * 1000;
const MAX_POLL_INTERVAL_MS = 24 * 60 * 60 * 1000;

@Injectable({
  providedIn: 'root',
})
export class IssueService {
  private _pendingIssueImports = new Map<
    string,
    { promise: Promise<AddedIssueTask | undefined>; hasForegroundRequest: boolean }
  >();
  private _taskService = inject(TaskService);
  private _taskSchedulingService = inject(TaskSchedulingService);
  private _taskArchiveOrchestrator = inject(TaskArchiveOrchestratorService);
  private _pendingRemoteIssueDelete = inject(PendingRemoteIssueDeleteService);
  private _jiraCommonInterfacesService = inject(JiraCommonInterfacesService);
  private _plainspaceCommonInterfaceService = inject(PlainspaceCommonInterfacesService);
  private _calendarCommonInterfaceService = inject(CalendarCommonInterfacesService);
  private _issueProviderService = inject(IssueProviderService);
  private _workContextService = inject(WorkContextService);
  private _snackService = inject(SnackService);
  private _translateService = inject(TranslateService);
  private _projectService = inject(ProjectService);
  private _calendarIntegrationService = inject(CalendarIntegrationService);
  private _store = inject(Store);
  private _globalProgressBarService = inject(GlobalProgressBarService);
  private _navigateToTaskService = inject(NavigateToTaskService);
  private _pluginAdapter = inject(PluginIssueProviderAdapterService);
  private _pluginRegistry = inject(PluginIssueProviderRegistryService);
  private _globalConfigService = inject(GlobalConfigService);
  private _dateService = inject(DateService);

  ISSUE_SERVICE_MAP: { [key: string]: IssueServiceInterface } = {
    [JIRA_TYPE]: this._jiraCommonInterfacesService,
    [ICAL_TYPE]: this._calendarCommonInterfaceService,
    [PLAINSPACE_TYPE]: this._plainspaceCommonInterfaceService,
  };

  ISSUE_REFRESH_MAP: {
    [issueProviderId: string]: { [issueId: string]: Subject<IssueData> };
  } = {};

  testConnection(issueProviderCfg: IssueProvider): Promise<boolean> {
    const service = this._getService(issueProviderCfg.issueProviderKey);
    if (!service) {
      return Promise.resolve(false);
    }
    // Cast is safe: for built-in providers, IssueProvider extends IssueIntegrationCfg;
    // for plugin providers, the adapter internally casts to IssueProviderPluginType
    return service.testConnection(issueProviderCfg as IssueIntegrationCfg);
  }

  getById(
    issueType: IssueProviderKey,
    id: string | number,
    issueProviderId: string,
  ): Promise<IssueData | null> {
    const service = this._getService(issueType);
    if (!service) {
      return Promise.resolve(null);
    }
    return service.getById(id, issueProviderId);
  }

  // Keep Observable version for components that need real-time updates via refresh
  getById$(
    issueType: IssueProviderKey,
    id: string | number,
    issueProviderId: string,
  ): Observable<IssueData | null> {
    // account for (manual) issue refreshing
    if (!this.ISSUE_REFRESH_MAP[issueProviderId]) {
      this.ISSUE_REFRESH_MAP[issueProviderId] = {};
    }
    if (!this.ISSUE_REFRESH_MAP[issueProviderId][id]) {
      this.ISSUE_REFRESH_MAP[issueProviderId][id] = new Subject<IssueData>();
    }
    const service = this._getService(issueType);
    if (!service) {
      return of(null);
    }
    return from(service.getById(id, issueProviderId)).pipe(
      switchMap((issue) => merge(of(issue), this.ISSUE_REFRESH_MAP[issueProviderId][id])),
    );
  }

  /** Shows a freshly fetched issue wherever `getById$` streams that issue. */
  emitIssueRefresh(
    issueProviderId: string,
    issueId: string | number,
    issue: IssueData,
  ): void {
    this.ISSUE_REFRESH_MAP[issueProviderId]?.[issueId]?.next(issue);
  }

  searchIssues(
    searchTerm: string,
    issueProviderId: string,
    issueProviderKey: IssueProviderKey,
    isEmptySearch = false,
  ): Promise<SearchResultItem[]> {
    // check if text is more than just special chars
    if (searchTerm.replace(/[^\p{L}\p{N}]+/gu, '').length === 0 && !isEmptySearch) {
      return Promise.resolve([]);
    }
    const service = this._getService(issueProviderKey);
    if (!service) {
      return Promise.resolve([]);
    }
    return service.searchIssues(searchTerm, issueProviderId);
  }

  searchAllEnabledIssueProviders$(
    searchTerm: string,
  ): Observable<SearchResultItemWithProviderId[]> {
    return this._store.select(selectEnabledIssueProviders).pipe(
      switchMap((enabledProviders) => {
        if (enabledProviders.length === 0) {
          return of([]);
        }

        const searchObservables = enabledProviders.map((provider) =>
          from(
            this.searchIssues(searchTerm, provider.id, provider.issueProviderKey),
          ).pipe(
            map((results) =>
              results.map((result) => ({
                ...result,
                issueProviderId: provider.id,
              })),
            ),
            catchError((err: unknown) => {
              this._snackService.open({
                svgIco: this._getProviderIcon(provider.issueProviderKey),
                msg: T.F.ISSUE.S.ERR_GENERIC,
                type: 'ERROR',
                translateParams: {
                  issueProviderName: this._getProviderName(provider.issueProviderKey),
                  errTxt: getErrorTxt(err),
                },
              });
              // Re-throw original error to preserve stack trace
              throw err;
            }),
          ),
        );
        return forkJoin(searchObservables).pipe(map((results) => results.flat()));
      }),
    );
  }

  issueLink(
    issueType: IssueProviderKey,
    issueId: string | number,
    issueProviderId: string,
  ): Promise<string> {
    const service = this._getService(issueType);
    if (!service) {
      return Promise.resolve('');
    }
    return service.issueLink(issueId, issueProviderId);
  }

  getPollInterval(providerKey: IssueProviderKey, provider?: IssueProvider): number {
    return this._getPollInterval(providerKey, provider);
  }

  getMappedAttachments(
    issueType: IssueProviderKey,
    issueDataIN: IssueData,
  ): TaskAttachment[] {
    const service = this._getService(issueType);
    if (!service?.getMappedAttachments) {
      return [];
    }
    return service.getMappedAttachments(issueDataIN);
  }

  async checkAndImportNewIssuesToBacklogForProject(
    providerKey: IssueProviderKey,
    issueProviderId: string,
    isBackgroundPoll = false,
  ): Promise<void> {
    const service = this._getService(providerKey);
    if (!service?.getNewIssuesToAddToBacklog) {
      return;
    }
    // Background ('always'-mode) polls run every few minutes regardless of
    // navigation, so keep them quiet — only the import result snack below is
    // shown, and only when something is actually added.
    if (!isBackgroundPoll) {
      this._snackService.open({
        svgIco: this._getProviderIcon(providerKey),
        msg: T.F.ISSUE.S.POLLING_BACKLOG,
        isSpinner: true,
        translateParams: {
          issueProviderName: this._getProviderName(providerKey),
          issuesStr: this._translateService.instant(
            this._getIssueStrings(providerKey).ISSUES_STR,
          ),
        },
      });
    }

    const allExistingIssueIds: string[] | number[] =
      await this._taskArchiveOrchestrator.getAllIssueIdsForProviderEverywhere(
        issueProviderId,
      );
    // A task whose remote delete is still to come is no longer among them, but
    // its item is about to be deleted remotely: not new. Pending before the
    // request too, as a delete that completes while it is in flight leaves the
    // item in a list read before it.
    const pendingBefore = this._pendingRemoteIssueDelete.issueIds(issueProviderId);
    const potentialIssuesToAdd = (
      await service.getNewIssuesToAddToBacklog!(issueProviderId, allExistingIssueIds)
    ).filter(
      (issue) =>
        !pendingBefore.has(String(issue.id)) &&
        !this._pendingRemoteIssueDelete.has(issueProviderId, String(issue.id)),
    );

    // Compare as strings: task.issueId is stored as a string, but some providers
    // (formerly the built-in OpenProject) return numeric ids, which never matched and were re-imported
    // on every poll (#11223).
    const existingIssueIds = new Set<string>(
      (allExistingIssueIds as (string | number)[]).map(String),
    );
    const issuesToAdd: IssueDataReduced[] = potentialIssuesToAdd.filter(
      (issue: IssueDataReduced): boolean => !existingIssueIds.has(String(issue.id)),
    );

    // Already-imported recurring issues whose task may sit in the archive: those
    // are re-activated rather than imported (see isIssueAwaitingNextOccurrence).
    // Kept out of `issuesToAdd` so the import snack below still counts imports.
    const reactivationCandidates: IssueDataReduced[] = potentialIssuesToAdd.filter(
      (issue: IssueDataReduced): boolean =>
        existingIssueIds.has(String(issue.id)) &&
        isIssueAwaitingNextOccurrence(providerKey, issue),
    );
    if (reactivationCandidates.length) {
      await this._reactivateArchivedIssueTasks(
        providerKey,
        issueProviderId,
        reactivationCandidates,
        isBackgroundPoll,
      );
    }

    issuesToAdd.forEach((issue: IssueDataReduced) => {
      // TODO add correct project id
      // Every import here is an automatic backlog poll targeting the provider's
      // default project, so the currently-viewed context is incidental and must
      // not leak its tag onto the task (#8673). Flagging it here (rather than in
      // the effect) also covers the classic poll's mid-fetch context-switch race
      // — getTaskDefaults reads the *live* context after several awaits.
      this.addTaskFromIssue({
        issueDataReduced: issue,
        issueProviderId,
        issueProviderKey: providerKey,
        isAddToBacklog: true,
        isAutoImport: true,
      });
    });

    if (issuesToAdd.length === 1) {
      const issueTitle = this._getAddTaskData(providerKey, issuesToAdd[0]).title;
      this._snackService.open({
        svgIco: this._getProviderIcon(providerKey),
        msg: T.F.ISSUE.S.IMPORTED_SINGLE_ISSUE,
        translateParams: {
          issueProviderName: this._getProviderName(providerKey),
          issueStr: this._translateService.instant(
            this._getIssueStrings(providerKey).ISSUE_STR,
          ),
          issueTitle,
        },
      });
    } else if (issuesToAdd.length > 1) {
      this._snackService.open({
        svgIco: this._getProviderIcon(providerKey),
        msg: T.F.ISSUE.S.IMPORTED_MULTIPLE_ISSUES,
        translateParams: {
          issueProviderName: this._getProviderName(providerKey),
          issuesStr: this._translateService.instant(
            this._getIssueStrings(providerKey).ISSUES_STR,
          ),
          nr: issuesToAdd.length,
        },
      });
    }
  }

  async refreshIssueTask(
    task: Task,
    isNotifySuccess: boolean = true,
    isNotifyNoUpdateRequired: boolean = false,
  ): Promise<void> {
    const { issueId, issueType, issueProviderId } = task;

    if (!issueId || !issueType || !issueProviderId) {
      throw new Error('No issue task');
    }
    const service = this._getService(issueType);
    if (!service?.getFreshDataForIssueTask) {
      throw new Error(
        `Issue method getFreshDataForIssueTask not available for ${issueType}`,
      );
    }

    // NOTE: Interface defines single param but implementations may use additional params
    // TODO: Consider updating interface or refactoring implementations
    const update = await (
      service.getFreshDataForIssueTask as (
        task: Task,
        isNotifySuccess?: boolean,
        isNotifyNoUpdateRequired?: boolean,
      ) => ReturnType<IssueServiceInterface['getFreshDataForIssueTask']>
    )(task, isNotifySuccess, isNotifyNoUpdateRequired);

    if (update) {
      if (this.ISSUE_REFRESH_MAP[issueProviderId]?.[issueId]) {
        this.ISSUE_REFRESH_MAP[issueProviderId][issueId].next(update.issue);
      }
      this._updateTaskFromPoll(task, update.taskChanges);

      if (isNotifySuccess) {
        this._snackService.open({
          svgIco: this._getProviderIcon(issueType),
          msg: T.F.ISSUE.S.ISSUE_UPDATE_SINGLE,
          translateParams: {
            issueProviderName: this._getProviderName(issueType),
            issueStr: this._translateService.instant(
              this._getIssueStrings(issueType).ISSUE_STR,
            ),
            issueTitle: update.issueTitle,
          },
        });
      }
    } else if (isNotifyNoUpdateRequired) {
      this._snackService.open({
        svgIco: this._getProviderIcon(issueType),
        msg: T.F.ISSUE.S.ISSUE_NO_UPDATE_REQUIRED,
        translateParams: {
          issueProviderName: this._getProviderName(issueType),
        },
      });
    }
  }

  // TODO given we have issueProvider available, we could also just pass that
  async refreshIssueTasks(tasks: Task[], issueProvider: IssueProvider): Promise<void> {
    // dynamic map that has a list of tasks for every entry where the entry is an issue type
    const tasksIssueIdsByIssueProviderKey: Record<string, Task[]> = {};
    const tasksWithoutIssueId: Readonly<Task>[] = [];

    for (const task of tasks) {
      if (!task.issueId || !task.issueType) {
        tasksWithoutIssueId.push(task);
      } else if (!tasksIssueIdsByIssueProviderKey[task.issueType]) {
        tasksIssueIdsByIssueProviderKey[task.issueType] = [task];
      } else {
        tasksIssueIdsByIssueProviderKey[task.issueType].push(task);
      }
    }

    for (const pKey of Object.keys(tasksIssueIdsByIssueProviderKey)) {
      const providerKey = pKey as IssueProviderKey;
      IssueLog.log('POLLING CHANGES FOR ' + providerKey, {
        taskCount: tasksIssueIdsByIssueProviderKey[providerKey].length,
        taskIds: tasksIssueIdsByIssueProviderKey[providerKey].map((t) => t.id),
      });
      this._globalProgressBarService.countUp();

      const service = this._getService(providerKey);
      if (!service) {
        this._globalProgressBarService.countDown();
        continue;
      }

      let updates: {
        task: Task;
        taskChanges: Partial<Task>;
        issue: IssueData;
      }[] = [];
      try {
        updates = await service.getFreshDataForIssueTasks(
          tasksIssueIdsByIssueProviderKey[providerKey],
        );
      } finally {
        this._globalProgressBarService.countDown();
      }

      if (updates.length > 0) {
        for (const update of updates) {
          if (this.ISSUE_REFRESH_MAP[issueProvider.id]?.[update.task.issueId as string]) {
            this.ISSUE_REFRESH_MAP[issueProvider.id][update.task.issueId as string].next(
              update.issue,
            );
          }
          this._updateTaskFromPoll(update.task, update.taskChanges);
        }

        // Automatic polling stays quiet: an informational update snack would
        // swallow a pending HTTP error in SnackService's trailing debounce or
        // replace an already displayed error (including another provider's).
        // Successful updates still reach the tasks and their issue panels.
      }
    }

    for (const taskWithoutIssueId of tasksWithoutIssueId) {
      throw new Error('No issue task ' + taskWithoutIssueId.id);
    }
  }

  /** Returns the ID of the new task, or undefined if the issue already has a task. */
  async addTaskFromIssue(options: AddTaskFromIssueOptions): Promise<string | undefined> {
    const added = await this.addOrReuseTaskFromIssue(options);
    return added?.isNewTask ? added.taskId : undefined;
  }

  /** Like `addTaskFromIssue`, but also returns the task the issue already had. */
  async addOrReuseTaskFromIssue(
    options: AddTaskFromIssueOptions,
  ): Promise<AddedIssueTask | undefined> {
    const { issueDataReduced, issueProviderId } = options;
    if (!issueDataReduced || !issueDataReduced.id || !issueProviderId) {
      throw new Error('No issueData');
    }
    const key = this._getImportKey(issueProviderId, issueDataReduced.id);
    // Archive lookup is async: two clicks can both observe "not imported".
    const pending = this._pendingIssueImports.get(key);
    if (pending) {
      // Let one foreground caller finish its planning/board action when a
      // background import won. Further clicks must not repeat that completion.
      if (!options.isAutoImport && !pending.hasForegroundRequest) {
        pending.hasForegroundRequest = true;
        return pending.promise;
      }
      return undefined;
    }
    const promise = this._addTaskFromIssue(options);
    this._pendingIssueImports.set(key, {
      promise,
      hasForegroundRequest: !options.isAutoImport,
    });
    try {
      return await promise;
    } finally {
      this._pendingIssueImports.delete(key);
    }
  }

  private async _addTaskFromIssue({
    issueDataReduced,
    issueProviderId,
    issueProviderKey,
    additional = {},
    isAddToBacklog = false,
    isForceDefaultProject = false,
    isAutoImport = false,
  }: AddTaskFromIssueOptions): Promise<AddedIssueTask> {
    const issueIdCandidates = this._getIssueIdCandidates(
      issueProviderKey,
      issueDataReduced,
    );

    const existingTaskId = await this._checkAndHandleIssueAlreadyAdded(
      issueProviderKey,
      issueProviderId,
      issueDataReduced.id.toString(),
      issueIdCandidates,
    );
    if (existingTaskId) {
      return { taskId: existingTaskId, isNewTask: false };
    }

    // For calendar events, use deterministic ID to prevent duplicates across devices
    if (issueProviderKey === ICAL_TYPE) {
      additional = {
        ...additional,
        id: generateCalendarTaskId(issueProviderId, issueDataReduced.id.toString()),
      };
    } else if (issueProviderKey === PLAINSPACE_TYPE) {
      // Plainspace auto-imports in the background on every device, so concurrent
      // imports of the same issue must converge on one task id (see
      // generatePlainspaceTaskId) instead of creating cross-device duplicates.
      additional = {
        ...additional,
        id: generatePlainspaceTaskId(issueProviderId, issueDataReduced.id.toString()),
      };
    }

    const providerCfg = await firstValueFrom(
      this._issueProviderService.getCfgOnce$(issueProviderId, issueProviderKey),
    );

    const {
      title = null,
      related_to,
      ...additionalFromProviderIssueService
    } = this._getAddTaskData(issueProviderKey, issueDataReduced, providerCfg);
    IssueLog.log({
      hasRelatedTo: !!related_to,
      additionalKeys: Object.keys(additionalFromProviderIssueService),
    });

    const getTaskDefaults = (): Partial<TaskCopy> => {
      const defaultProjectId = providerCfg.defaultProjectId;
      const defaultTagIds = (providerCfg.defaultTagIds || []).filter(
        (id) => id !== TODAY_TAG.id,
      );
      const defaultNote = providerCfg.defaultNote;

      if (typeof this._workContextService.activeWorkContextId !== 'string') {
        throw new Error('No active work context id');
      }

      const result: Partial<TaskCopy> = {};
      if (
        defaultNote &&
        !(additionalFromProviderIssueService as Partial<TaskCopy>).notes
      ) {
        result.notes = defaultNote;
      }
      const { priority } = additionalFromProviderIssueService as Partial<TaskCopy>;
      if (providerCfg.defaultTaskPriority != null && priority === undefined) {
        result.priority = providerCfg.defaultTaskPriority;
      }

      if (
        this._workContextService.activeWorkContextType === WorkContextType.PROJECT &&
        !isForceDefaultProject
      ) {
        result.projectId =
          defaultProjectId || this._workContextService.activeWorkContextId;
        if (defaultTagIds.length) {
          result.tagIds = [...defaultTagIds];
        }
        return result;
      } else {
        // An automatic import (background backlog poll / calendar auto-import)
        // fires regardless of what the user is currently viewing, so the active
        // tag is incidental. Inheriting it would stamp an unrelated tag onto the
        // imported task and sync that stray tag to every device. Only inherit the
        // ambient tag for user-initiated (foreground) imports.
        const contextTagIds =
          !isAutoImport &&
          this._workContextService.activeWorkContextType === WorkContextType.TAG &&
          this._workContextService.activeWorkContextId !== TODAY_TAG.id
            ? [this._workContextService.activeWorkContextId]
            : [];
        result.tagIds = unique([...contextTagIds, ...defaultTagIds]);
        result.projectId = defaultProjectId || undefined;
        return result;
      }
    };

    const taskDefaults = getTaskDefaults();
    const providerTagIds = (additionalFromProviderIssueService as Partial<TaskCopy>)
      .tagIds;
    if (Array.isArray(providerTagIds)) {
      taskDefaults.tagIds = unique([...(taskDefaults.tagIds ?? []), ...providerTagIds]);
    }

    const taskData = {
      issueType: issueProviderKey,
      issueProviderId: issueProviderId,
      issueId: issueDataReduced.id.toString(),
      issueWasUpdated: false,
      issueLastUpdated: Date.now(),
      // Default plan for today unless a precise time is provided by provider.
      // Skip when going to backlog — a backlog task that's also "due today"
      // shows up in the Today tab, defeating the point of the backlog.
      // The key is set to undefined, not omitted: with the Today view open,
      // TaskService.createNewTaskWithDefaults dates every task that lacks the
      // key, so a background import would land in Today (#12588).
      dueDay: isAddToBacklog ? undefined : this._dateService.todayStr(),
      ...additionalFromProviderIssueService,
      ...taskDefaults,
      ...additional,
    };

    // If a precise start time is provided by the provider, avoid setting dueDay as well
    if ((taskData as Partial<TaskCopy>).dueWithTime) {
      (taskData as Partial<TaskCopy>).dueDay = undefined;
    }

    let taskId: string | undefined;

    // parentTaskId is the SP task under which _addSubTasks should attach children.
    // When the task is added as a sub-task, this is the root SP parent (not the
    // newly-added sub-task itself), as the stored tree has only two levels.
    let subTaskParentId: string | undefined;

    if (related_to) {
      const subTaskResult = await this._tryAddSubTask({
        title: title as string,
        taskData,
        issueParentId: related_to,
        issueProviderId,
        issueProviderKey,
      });
      taskId = subTaskResult?.taskId;
      subTaskParentId = subTaskResult?.parentTaskId;
    }

    // add new task (also fallback when parent id of subtask is not found)
    if (!taskId) {
      // A Plainspace title is shared and syncs both ways: short syntax would
      // strip "#tag", "1h" or "@tomorrow" from it, and that edit would be
      // pushed to everyone in the Space. Other providers keep parsing.
      const isIgnoreShortSyntax = issueProviderKey === PLAINSPACE_TYPE;
      taskId = taskData.dueWithTime
        ? await this._taskSchedulingService.addAndSchedule(
            title,
            taskData,
            taskData.dueWithTime,
            undefined,
            isIgnoreShortSyntax,
          )
        : this._taskService.add(
            title,
            isAddToBacklog,
            taskData,
            false,
            isIgnoreShortSyntax,
          );

      // TODO more elegant solution for skipped calendar events
      if (issueProviderKey === ICAL_TYPE) {
        this._calendarIntegrationService.skipCalendarEvent(
          issueDataReduced as ICalIssueReduced,
        );
      }

      subTaskParentId = taskId;
    }

    // Handle subtasks if provider supports it
    if (this._hasSubTasks(issueProviderKey) && subTaskParentId) {
      await this._addSubTasks({
        issueDataReduced,
        taskId,
        parentTaskId: subTaskParentId,
        issueProviderId,
        issueProviderKey,
      });
    }

    return { taskId, isNewTask: true };
  }

  // The plugin adapter serves every plugin, so ask the plugin itself.
  private _hasSubTasks(key: IssueProviderKey): boolean {
    if (this._pluginRegistry.hasProvider(key)) {
      return !!this._pluginRegistry.getProvider(key)?.definition.getSubTasks;
    }
    return !!this._getService(key)?.getSubTasks;
  }

  private async _addSubTasks({
    issueDataReduced,
    taskId,
    parentTaskId,
    issueProviderId,
    issueProviderKey,
  }: {
    issueDataReduced: IssueDataReduced;
    taskId: string;
    parentTaskId: string;
    issueProviderId: string;
    issueProviderKey: IssueProviderKey;
  }): Promise<void> {
    const provider = this._getService(issueProviderKey);
    if (!provider?.getSubTasks) {
      return;
    }
    try {
      const subtasks = await provider.getSubTasks(
        issueDataReduced.id,
        issueProviderId,
        issueDataReduced,
      );

      if (!subtasks || subtasks.length === 0) {
        return;
      }
      // plugin providers build field values and sync baselines from the config
      const providerCfg = await firstValueFrom(
        this._issueProviderService.getCfgOnce$(issueProviderId, issueProviderKey),
      );

      // Subtasks that others can show under; the top-level task is not one.
      const subTaskIdByIssueId = new Map<string, string>();
      if (taskId !== parentTaskId) {
        subTaskIdByIssueId.set(String(issueDataReduced.id), taskId);
      }

      await this._forEachNotImported(subtasks, issueProviderId, (subtask) => {
        const {
          title: subTaskTitle,
          related_to,
          ...subTaskAdditional
        } = this._getAddTaskData(issueProviderKey, subtask, providerCfg);
        const nestedUnderId = subTaskIdByIssueId.get(String(related_to));

        const subTaskId = this._taskService.addSubTaskTo(parentTaskId, {
          title: subTaskTitle,
          issueType: issueProviderKey,
          issueProviderId: issueProviderId,
          issueId: subtask.id.toString(),
          issueWasUpdated: false,
          issueLastUpdated: Date.now(),
          ...subTaskAdditional,
          ...(nestedUnderId ? { nestedUnderId } : {}),
        });
        subTaskIdByIssueId.set(String(subtask.id), subTaskId);
      });
    } catch (e) {
      IssueLog.warn('Failed to add subtasks for ' + issueProviderKey, e);
    }
  }

  private _getImportKey(issueProviderId: string, issueId: string | number): string {
    return JSON.stringify([issueProviderId, String(issueId)]);
  }

  /**
   * Calls `add` for each issue without a task, active or archived. The issues
   * are marked as pending first: a poll imports in parallel, so the same issue
   * can also arrive on its own or below another parent during the lookup.
   */
  private async _forEachNotImported(
    issues: IssueDataReduced[],
    issueProviderId: string,
    add: (issue: IssueDataReduced) => void,
  ): Promise<void> {
    const claimed = new Map<string, IssueDataReduced>();
    for (const issue of issues) {
      const key = this._getImportKey(issueProviderId, issue.id);
      if (!this._pendingIssueImports.has(key)) {
        claimed.set(key, issue);
        this._pendingIssueImports.set(key, {
          promise: Promise.resolve(undefined),
          hasForegroundRequest: true,
        });
      }
    }
    try {
      const existingIds = new Set(
        (
          await this._taskArchiveOrchestrator.getAllIssueIdsForProviderEverywhere(
            issueProviderId,
          )
        ).map(String),
      );
      [...claimed.values()]
        .filter((issue) => !existingIds.has(String(issue.id)))
        .forEach(add);
    } finally {
      claimed.forEach((_, key) => this._pendingIssueImports.delete(key));
    }
  }

  private async _tryAddSubTask({
    title,
    taskData,
    issueParentId,
    issueProviderId,
    issueProviderKey,
  }: {
    title: string;
    taskData: Partial<Task>;
    issueParentId: string;
    issueProviderId: string;
    issueProviderKey: IssueProviderKey;
  }): Promise<{ taskId: string; parentTaskId: string } | undefined> {
    const parentTask =
      await this._taskArchiveOrchestrator.checkForTaskWithIssueEverywhere(
        issueParentId,
        issueProviderKey,
        issueProviderId,
      );

    // Archived parents cannot receive new sub-tasks (the reducer no-ops silently).
    // Fall through so the child is added as a top-level task instead.
    if (!parentTask || parentTask.isFromArchive) {
      return undefined;
    }

    const subTaskData = { title, ...taskData } as Partial<TaskCopy>;
    if (subTaskData.dueWithTime) {
      subTaskData.dueDay = undefined;
    }

    // The stored tree has only two levels. If the resolved parent is itself a
    // sub-task (has a parentId), attach to its root parent so the new task
    // becomes a sibling of the parent, and only shows under it.
    const effectiveParentId = parentTask.task.parentId || parentTask.task.id;
    if (parentTask.task.parentId) {
      subTaskData.nestedUnderId = parentTask.task.id;
    }
    const taskId = this._taskService.addSubTaskTo(effectiveParentId, subTaskData);
    return { taskId, parentTaskId: effectiveParentId };
  }

  /**
   * Prepare the next occurrence before restoring it, so schedule, reminder and
   * provider baselines replay together. Time history and completed subtasks
   * carry over, matching the active-task poll's parent-only reopen.
   */
  private async _reactivateArchivedIssueTasks(
    providerKey: IssueProviderKey,
    issueProviderId: string,
    issues: IssueDataReduced[],
    isBackgroundPoll: boolean,
  ): Promise<void> {
    for (const issue of issues) {
      const res = await this._taskArchiveOrchestrator.checkForTaskWithIssueEverywhere(
        issue.id.toString(),
        providerKey,
        issueProviderId,
      );
      if (!res?.isFromArchive) {
        continue;
      }

      let task: Task;
      try {
        const { changes } = withRemindAtForDueChange(
          res.task,
          this._getAddTaskData(providerKey, issue),
          this._globalConfigService.cfg()?.reminder.defaultTaskRemindOption ??
            DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!,
        );
        // Archiving clears the schedule but leaves remindAt behind. Restore
        // inserts complete entities, so omitting the old reminder is wire-safe.
        task = { ...res.task, remindAt: undefined, ...changes };
      } catch {
        IssueLog.err('Plainspace: invalid issue data, skipping task reactivation');
        continue;
      }

      const subTasks = (res.subTasks || []).map((subTask) => ({
        ...subTask,
        remindAt: undefined,
      }));
      this._taskArchiveOrchestrator.restoreTask(task, subTasks);

      // Background ('always'-mode) polls stay quiet, same as the import snack
      // above: the task reappearing in the project is the signal.
      if (!isBackgroundPoll) {
        this._snackService.open({
          ico: 'info',
          msg: T.F.TASK.S.FOUND_RESTORE_FROM_ARCHIVE,
          translateParams: { title: res.task.title },
        });
      }
    }
  }

  /** Returns the ID of the task the issue already has, which it restores or moves here. */
  private async _checkAndHandleIssueAlreadyAdded(
    issueType: IssueProviderKey,
    issueProviderId: string,
    issueId: string,
    issueIdCandidates: string[] = [],
  ): Promise<string | undefined> {
    let res: Awaited<
      ReturnType<typeof this._taskArchiveOrchestrator.checkForTaskWithIssueEverywhere>
    > | null = null;
    for (const candidateId of unique([issueId, ...issueIdCandidates])) {
      res = await this._taskArchiveOrchestrator.checkForTaskWithIssueEverywhere(
        candidateId,
        issueType,
        issueProviderId,
      );
      if (res) {
        break;
      }
    }

    if (res?.isFromArchive) {
      this._taskArchiveOrchestrator.restoreTask(res.task, res.subTasks || []);
      this._snackService.open({
        ico: 'info',
        msg: T.F.TASK.S.FOUND_RESTORE_FROM_ARCHIVE,
        translateParams: { title: res.task.title },
      });
      return res.task.id;
    } else if (res?.task) {
      if (
        res.task.projectId &&
        res.task.projectId === this._workContextService.activeWorkContextId
      ) {
        // If the existing task is already in this project's backlog, don't
        // yank it to Today — that's the whole point of the backlog. Without
        // this guard, every poll that surfaces an already-imported issue
        // promotes the task, which spams Today with issues the user
        // consciously parked in Backlog.
        const project = await firstValueFrom(
          this._projectService.getByIdOnce$(res.task.projectId),
        );
        const isInBacklog = !!project?.backlogTaskIds?.includes(res.task.id);
        if (isInBacklog) {
          const taskId = res.task.id;
          this._snackService.open({
            ico: 'info',
            msg: T.F.TASK.S.TASK_ALREADY_EXISTS,
            translateParams: { title: res.task.title },
            actionStr: T.F.TASK.S.GO_TO_TASK,
            actionFn: () => {
              this._navigateToTaskService.navigate(taskId, false);
            },
          });
          return res.task.id;
        }
        this._projectService.moveTaskToTodayList(res.task.id, res.task.projectId);
        this._snackService.open({
          ico: 'arrow_upward',
          msg: T.F.TASK.S.FOUND_MOVE_FROM_BACKLOG,
          translateParams: { title: res.task.title },
        });
        return res.task.id;
      } else if (issueType === ICAL_TYPE) {
        // For calendar events, don't move to today - just show snackbar with navigation
        const taskId = res.task.id;
        this._snackService.open({
          ico: 'info',
          msg: T.F.TASK.S.TASK_ALREADY_EXISTS,
          translateParams: { title: res.task.title },
          actionStr: T.F.TASK.S.GO_TO_TASK,
          actionFn: () => {
            this._navigateToTaskService.navigate(taskId, false);
          },
        });
        return res.task.id;
      } else {
        const taskWithTaskSubTasks = await this._taskService
          .getByIdWithSubTaskData$(res.task.id)
          .toPromise();
        // Nothing to move if the task vanished between the lookup and here (#9946).
        if (!taskWithTaskSubTasks) {
          return undefined;
        }
        this._taskService.moveToCurrentWorkContext(taskWithTaskSubTasks);
        this._snackService.open({
          ico: 'arrow_upward',
          msg: T.F.TASK.S.FOUND_MOVE_FROM_OTHER_LIST,
          translateParams: {
            title: res.task.title,
            contextTitle: res.task.projectId
              ? ((await this._projectService.getByIdOnce$(res.task.projectId).toPromise())
                  ?.title ?? _MISSING_PROJECT_)
              : 'another tag',
          },
        });
        return res.task.id;
      }
    }

    return undefined;
  }

  /**
   * A poll result is applied as a plain `updateTask`, which never touches
   * `remindAt`. Derive it here so a remote (re)schedule lands with its reminder
   * in the same op (#10047) — same default the import path uses.
   *
   * A remote unschedule is two ops on purpose: `remindAt: undefined` inside
   * `updateTask` is dropped by JSON serialization and never replays on other
   * devices (#9776), so the clear goes through `dismissReminderOnly`, whose
   * reducer sets it deterministically. Rare enough that the extra op is fine.
   */
  private _updateTaskFromPoll(task: Task, taskChangesIn: Partial<Task>): void {
    // A done write to a task that is already done would only stamp a new
    // `doneOn`: it moves the completion date and turns a won't-do task into a
    // completed one (`isWontDoTask`).
    const { isDone, ...rest } = taskChangesIn;
    const taskChanges = isDone === true && task.isDone ? rest : taskChangesIn;
    const { changes, isClearRemindAt } = withRemindAtForDueChange(
      task,
      taskChanges,
      this._globalConfigService.cfg()?.reminder.defaultTaskRemindOption ??
        DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!,
    );
    this._taskService.update(task.id, changes);
    if (isClearRemindAt) {
      this._store.dispatch(
        TaskSharedActions.dismissReminderOnly({ id: task.id, isSkipSnack: true }),
      );
    }
  }

  private _getService(key: IssueProviderKey): IssueServiceInterface | undefined {
    // Registry-first: check plugin registry before built-in map.
    // This handles both 'plugin:*' keys AND migrated keys like 'GITHUB'.
    if (this._pluginRegistry.hasProvider(key)) {
      return this._pluginAdapter;
    }
    return this.ISSUE_SERVICE_MAP[key];
  }

  private _getProviderIcon(key: IssueProviderKey): string | undefined {
    if (this._pluginRegistry.hasProvider(key)) {
      return this._pluginRegistry.getSvgIcon(key);
    }
    return ISSUE_PROVIDER_ICON_MAP[key as BuiltInIssueProviderKey];
  }

  private _getProviderName(key: IssueProviderKey): string {
    if (this._pluginRegistry.hasProvider(key)) {
      return this._pluginRegistry.getName(key);
    }
    return ISSUE_PROVIDER_HUMANIZED[key as BuiltInIssueProviderKey];
  }

  private _getIssueStrings(key: IssueProviderKey): {
    ISSUE_STR: string;
    ISSUES_STR: string;
  } {
    if (this._pluginRegistry.hasProvider(key)) {
      return this._pluginRegistry.getIssueStrings(key);
    }
    return ISSUE_STR_MAP[key] ?? DEFAULT_ISSUE_STRS;
  }

  private _getPollInterval(key: IssueProviderKey, provider?: IssueProvider): number {
    if (this._pluginRegistry.hasProvider(key)) {
      const getPollIntervalMs =
        this._pluginRegistry.getProvider(key)?.definition.getPollIntervalMs;
      const pluginConfig = (provider as { pluginConfig?: Record<string, unknown> })
        ?.pluginConfig;
      if (getPollIntervalMs && pluginConfig) {
        try {
          const ms = getPollIntervalMs(pluginConfig);
          if (Number.isFinite(ms) && ms > 0) {
            return Math.min(Math.max(ms, MIN_POLL_INTERVAL_MS), MAX_POLL_INTERVAL_MS);
          }
        } catch (e) {
          IssueLog.err('getPollIntervalMs failed for ' + key, e);
        }
      }
      return this._pluginRegistry.getPollIntervalMs(key);
    }
    const service = this.ISSUE_SERVICE_MAP[key];
    if (provider && service?.getPollIntervalForCfg) {
      return service.getPollIntervalForCfg(provider as IssueIntegrationCfg);
    }
    return service?.pollInterval ?? 0;
  }

  private _getAddTaskData(
    issueProviderKey: IssueProviderKey,
    issueReduced: IssueDataReduced,
    cfg?: unknown,
  ): IssueTask {
    const service = this._getService(issueProviderKey);
    if (!service?.getAddTaskData) {
      throw new Error('Issue method not available');
    }
    const serviceWithCfg = service as IssueServiceInterface & {
      getAddTaskDataForCfg?: (issueData: IssueDataReduced, cfg: unknown) => IssueTask;
    };
    const r =
      cfg && serviceWithCfg.getAddTaskDataForCfg
        ? serviceWithCfg.getAddTaskDataForCfg(issueReduced, cfg)
        : service.getAddTaskData(issueReduced);
    typia.assert<IssueTask>(r);
    return r;
  }

  private _getIssueIdCandidates(
    issueProviderKey: IssueProviderKey,
    issueDataReduced: IssueDataReduced,
  ): string[] | undefined {
    if (issueProviderKey !== ICAL_TYPE) {
      return undefined;
    }
    return getCalendarEventIdCandidates(issueDataReduced as ICalIssueReduced);
  }

  // TODO if we need to refresh data on after add, this is how we would do it
  // try {
  //   const freshIssueData = await this.ISSUE_SERVICE_MAP[issueProviderKey]
  //     .getById$(issueDataReduced.issueData.id, issueProvider.id)
  //     .toPromise();
  //   // eslint-disable-next-line @typescript-eslint/no-shadow
  //   const { title = null, ...additionalFields } =
  //     this.ISSUE_SERVICE_MAP[issueProviderKey].getAddTaskData(freshIssueData);
  //   this._taskService.update(taskId, {});
  // } catch (e) {
  //   IssueLog.err(e);
  //   this._taskService.remove(taskId);
  //   // TODO show error msg
  // }
}

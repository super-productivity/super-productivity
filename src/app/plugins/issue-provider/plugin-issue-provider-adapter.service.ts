import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { HttpErrorResponse } from '@angular/common/http';
import {
  IssueData,
  IssueDataReduced,
  IssueIntegrationCfg,
  IssueProviderPluginType,
  SearchResultItem,
} from '../../features/issue/issue.model';
import {
  IssueProviderPluginDefinition,
  PluginFieldMapping,
  PluginHttp,
  PluginIssue,
  RegisteredPluginIssueProvider,
} from './plugin-issue-provider.model';
import { IssueServiceInterface } from '../../features/issue/issue-service-interface';
import { IssueTask, Task } from '../../features/tasks/task.model';
import { PluginIssueProviderRegistryService } from './plugin-issue-provider-registry.service';
import { PluginHttpService } from './plugin-http.service';
import { selectIssueProviderById } from '../../features/issue/store/issue-provider.selectors';
import { firstValueFrom, forkJoin } from 'rxjs';
import { SnackService } from '../../core/snack/snack.service';
import { TaskService } from '../../features/tasks/task.service';
import { TagService } from '../../features/tag/tag.service';
import { sortTagLabels } from './plugin-tag-utils';
import { extractPluginSyncValues } from './plugin-sync-values';
import { getSyncDirectionMapping } from './plugin-sync-direction.util';
import { getDbDateStr } from '../../util/get-db-date-str';
import { unique } from '../../util/unique';
import { T } from '../../t.const';
import { getErrorTxt } from '../../util/get-error-text';
import { throwHandledError } from '../../util/throw-handled-error';
import { PluginLog } from '../../core/log';
import { withPluginOAuthTokenKey } from '../oauth/plugin-oauth-token-key.util';
import { selectTaskEntities } from '../../features/tasks/store/task.selectors';
import { GlobalConfigService } from '../../features/config/global-config.service';

// Same shape as short-syntax-shared.reducer.ts: Task's fields are readonly,
// so a partial that fields can be deleted from needs the modifier stripped.
type MutableTaskChanges = { -readonly [K in keyof Task]?: Task[K] };

const DEFAULT_DONE_STATES = ['closed', 'done', 'completed', 'resolved'];

const ISSUE_NOT_FOUND = 'ISSUE_NOT_FOUND';

/** A refresh request that failed for another reason than a missing issue. */
interface FetchFailed {
  fetchError: unknown;
  providerName: string;
}

const isFetchFailed = (v: unknown): v is FetchFailed =>
  !!v && typeof v === 'object' && 'fetchError' in v;

// HttpClient rejects with an HttpErrorResponse; the native HTTP path (WebDAV
// verbs on mobile) and plugins that look an item up themselves reject with an
// error carrying `status`.
const getErrorStatus = (e: unknown): number | undefined => {
  if (e instanceof HttpErrorResponse) {
    return e.status;
  }
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
};

interface FreshIssueData {
  taskChanges: Partial<Task>;
  issue: IssueData;
  issueTitle: string;
}

interface FreshTaskData {
  task: Task;
  taskChanges: Partial<Task>;
  issue: IssueData;
}

@Injectable({ providedIn: 'root' })
export class PluginIssueProviderAdapterService implements IssueServiceInterface {
  private _registry = inject(PluginIssueProviderRegistryService);
  private _pluginHttp = inject(PluginHttpService);
  private _store = inject(Store);
  private _snackService = inject(SnackService);
  private _taskService = inject(TaskService);
  private _tagService = inject(TagService);
  private _globalConfigService = inject(GlobalConfigService);

  // Tasks already warned about a missing issue this session, so a poll every
  // few minutes does not repeat the warning.
  private _notFoundWarnedKeys = new Set<string>();

  // Not meaningful for a multi-plugin adapter, but required by interface
  pollInterval = 0;

  isEnabled(): boolean {
    return true;
  }

  async testConnection(cfg: IssueIntegrationCfg): Promise<boolean> {
    const pluginCfg = this._asPluginCfg(cfg);
    if (!pluginCfg) {
      return false;
    }
    const resolved = this._resolve(pluginCfg);
    if (!resolved) {
      return false;
    }
    const { provider, http } = resolved;
    if (!provider.definition.testConnection) {
      return true;
    }
    try {
      return await provider.definition.testConnection(pluginCfg.pluginConfig, http);
    } catch (e) {
      PluginLog.err(
        `[PluginIssueAdapter] testConnection failed for ${pluginCfg.issueProviderKey}:`,
        e,
      );
      // Rethrow rather than collapsing to `false`: the only caller is the provider
      // dialog's Test connection button, and swallowing the reason left every
      // plugin provider with nothing to show but "Connection failed" (#9635).
      throw e;
    }
  }

  async issueLink(issueId: string | number, issueProviderId: string): Promise<string> {
    const cfg = await this._getCfg(issueProviderId);
    if (!cfg) {
      return '';
    }
    const provider = this._registry.getProvider(cfg.issueProviderKey);
    if (!provider) {
      return '';
    }
    try {
      const link = provider.definition.getIssueLink(String(issueId), cfg.pluginConfig);
      if (link) {
        return link;
      }
    } catch (e) {
      PluginLog.err(
        `[PluginIssueAdapter] getIssueLink failed for ${cfg.issueProviderKey}:`,
        e,
      );
    }
    // Fallback for providers whose links can't be derived from id + config
    // (e.g. Linear, whose URL needs the workspace slug): the canonical URL is
    // carried on the issue itself, so fetch it on demand. Only where issues
    // show a link at all: CalDAV todos have none, and the request would run on
    // every context menu.
    if (!provider.definition.issueDisplay.some((field) => field.type === 'link')) {
      return '';
    }
    try {
      const issue = (await this.getById(issueId, issueProviderId)) as PluginIssue | null;
      return issue?.url ?? '';
    } catch (e) {
      PluginLog.err(
        `[PluginIssueAdapter] getIssueLink url fallback failed for ${cfg.issueProviderKey}:`,
        e,
      );
      return '';
    }
  }

  async getById(id: string | number, issueProviderId: string): Promise<IssueData | null> {
    const cfg = await this._getCfg(issueProviderId);
    if (!cfg) {
      return null;
    }
    const resolved = this._resolve(cfg);
    if (!resolved) {
      return null;
    }
    try {
      return await resolved.provider.definition.getById(
        String(id),
        cfg.pluginConfig,
        resolved.http,
      );
    } catch (e) {
      PluginLog.err(
        `[PluginIssueAdapter] getById failed for ${cfg.issueProviderKey}:`,
        e,
      );
      return null;
    }
  }

  /** Uploads a file to the issue via the plugin's `uploadAttachment`; throws on failure. */
  async uploadAttachment(
    issueProviderId: string,
    issueId: string,
    file: File,
  ): Promise<void> {
    const cfg = await this._getCfg(issueProviderId);
    const resolved = cfg && this._resolve(cfg);
    const definition = resolved?.provider.definition;
    if (!cfg || !resolved || !definition?.uploadAttachment) {
      throw new Error('Attachment upload is not available for this issue provider');
    }
    await definition.uploadAttachment(issueId, file, cfg.pluginConfig, resolved.http);
  }

  getAddTaskData(issueData: IssueDataReduced): IssueTask {
    return {
      ...this._buildBaseIssueTask(issueData as PluginIssue),
      ...this._getParentRelation(issueData),
    };
  }

  getAddTaskDataForCfg(issueData: IssueDataReduced, cfg: unknown): IssueTask {
    const pluginCfg = this._asPluginCfg(cfg);
    if (!pluginCfg) {
      return this.getAddTaskData(issueData);
    }

    const provider = this._registry.getProvider(pluginCfg.issueProviderKey);
    if (!provider) {
      return this.getAddTaskData(issueData);
    }

    const issue = issueData as PluginIssue;
    const twoWaySync =
      (pluginCfg.pluginConfig?.['twoWaySync'] as Record<string, string>) ?? {};
    const syncValues = extractPluginSyncValues(provider.definition, issue, twoWaySync);
    const tagIds = this._extractInitialTagIds(provider, syncValues, pluginCfg, issue);

    return {
      ...this._getAddTaskDataForProvider(issue, provider, syncValues),
      ...(tagIds ? { tagIds } : {}),
      ...this._getParentRelation(issueData),
      issueLastSyncedValues: syncValues,
    };
  }

  async getSubTasks(
    issueId: string | number,
    issueProviderId: string,
  ): Promise<IssueDataReduced[]> {
    const cfg = await this._getCfg(issueProviderId);
    const resolved = cfg && this._resolve(cfg);
    const getSubTasks = resolved?.provider.definition.getSubTasks;
    if (!cfg || !resolved || !getSubTasks) {
      return [];
    }
    const parentId = String(issueId);
    const results = await getSubTasks(parentId, cfg.pluginConfig, resolved.http);
    // a self-referencing item would become its own subtask
    return results.filter((r) => r.id !== parentId);
  }

  async searchIssues(
    searchTerm: string,
    issueProviderId: string,
  ): Promise<SearchResultItem[]> {
    const cfg = await this._getCfg(issueProviderId);
    if (!cfg) {
      return [];
    }
    const resolved = this._resolve(cfg);
    if (!resolved) {
      return [];
    }
    try {
      const results = await resolved.provider.definition.searchIssues(
        searchTerm,
        cfg.pluginConfig,
        resolved.http,
      );
      return results.map((r) => ({
        title: r.title,
        issueType: cfg.issueProviderKey,
        issueData: r,
      })) as SearchResultItem[];
    } catch (e) {
      PluginLog.err(
        `[PluginIssueAdapter] searchIssues failed for ${cfg.issueProviderKey}:`,
        e,
      );
      this._snackService.open({
        type: 'ERROR',
        msg: `Search failed for ${resolved.provider.name}`,
      });
      return [];
    }
  }

  /** `isNotifyNoUpdateRequired`: the user asked for this refresh (`refreshIssueTask`). */
  async getFreshDataForIssueTask(
    task: Task,
    _isNotifySuccess?: boolean,
    isNotifyNoUpdateRequired?: boolean,
  ): Promise<FreshIssueData | null> {
    const result = await this._fetchFreshData(task);
    if (result === ISSUE_NOT_FOUND) {
      this._warnIssuesNotFound([task]);
      return null;
    }
    if (isFetchFailed(result)) {
      // A background refresh stays quiet, the next poll retries. One the user
      // asked for says it failed, not that no update was needed.
      if (isNotifyNoUpdateRequired) {
        const errTxt = getErrorTxt(result.fetchError);
        this._snackService.open({
          type: 'ERROR',
          msg: T.F.ISSUE.S.ERR_GENERIC,
          translateParams: { issueProviderName: result.providerName, errTxt },
        });
        // _fetchFreshData logged the error; a fixed text keeps the global
        // handler from logging the server's answer a second time
        throwHandledError('Issue refresh failed');
      }
      return null;
    }
    return result;
  }

  private async _fetchFreshData(
    task: Task,
  ): Promise<FreshIssueData | typeof ISSUE_NOT_FOUND | FetchFailed | null> {
    if (!task.issueProviderId || !task.issueId) {
      return null;
    }
    const cfg = await this._getCfg(task.issueProviderId);
    if (!cfg) {
      return null;
    }
    const resolved = this._resolve(cfg);
    if (!resolved) {
      return null;
    }
    try {
      const issue = await resolved.provider.definition.getById(
        task.issueId,
        cfg.pluginConfig,
        resolved.http,
      );
      return issue ? this._toFreshData(task, issue, cfg, resolved) : null;
    } catch (e) {
      // Not proof of a deletion: GitLab also answers 404 when the token lost
      // access, and a wrong base URL or proxy 404s every issue. Never delete here.
      const status = getErrorStatus(e);
      if (status === 404 || status === 410) {
        return ISSUE_NOT_FOUND;
      }
      PluginLog.err(
        `[PluginIssueAdapter] getFreshDataForIssueTask failed for ${cfg.issueProviderKey}:`,
        e,
      );
      return { fetchError: e, providerName: resolved.provider.name };
    }
  }

  async getFreshDataForIssueTasks(tasks: Task[]): Promise<FreshTaskData[]> {
    const results: FreshTaskData[] = [];
    const tasksByProviderId = new Map<string, Task[]>();
    for (const task of tasks) {
      if (task.issueProviderId && task.issueId) {
        const group = tasksByProviderId.get(task.issueProviderId) ?? [];
        group.push(task);
        tasksByProviderId.set(task.issueProviderId, group);
      }
    }
    for (const [issueProviderId, group] of tasksByProviderId) {
      results.push(...(await this._getFreshDataForProviderTasks(issueProviderId, group)));
    }
    return results;
  }

  private async _getFreshDataForProviderTasks(
    issueProviderId: string,
    tasks: Task[],
  ): Promise<FreshTaskData[]> {
    const cfg = await this._getCfg(issueProviderId);
    const resolved = cfg && this._resolve(cfg);
    const getByIds = resolved?.provider.definition.getByIds;
    if (!cfg || !resolved || !getByIds) {
      const results: FreshTaskData[] = [];
      const notFoundTasks: Task[] = [];
      for (const task of tasks) {
        const result = await this._fetchFreshData(task);
        if (result === ISSUE_NOT_FOUND) {
          notFoundTasks.push(task);
        } else if (result && !isFetchFailed(result)) {
          results.push({ task, taskChanges: result.taskChanges, issue: result.issue });
        }
      }
      this._warnIssuesNotFound(notFoundTasks);
      return results;
    }
    try {
      const ids = [...new Set(tasks.map((task) => task.issueId as string))];
      const issues = await getByIds(ids, cfg.pluginConfig, resolved.http);
      const issuesById = new Map(issues.map((issue) => [String(issue.id), issue]));
      return tasks.flatMap((task) => {
        const issue = issuesById.get(task.issueId as string);
        const result = issue && this._toFreshData(task, issue, cfg, resolved);
        return result
          ? [{ task, taskChanges: result.taskChanges, issue: result.issue }]
          : [];
      });
    } catch (e) {
      PluginLog.err(
        `[PluginIssueAdapter] getByIds failed for ${cfg.issueProviderKey}:`,
        e,
      );
      return [];
    }
  }

  async getNewIssuesToAddToBacklog(
    issueProviderId: string,
    allExistingIssueIds: string[] | number[],
  ): Promise<IssueDataReduced[]> {
    const cfg = await this._getCfg(issueProviderId);
    if (!cfg) {
      return [];
    }
    const resolved = this._resolve(cfg);
    if (!resolved || !resolved.provider.definition.getNewIssuesForBacklog) {
      return [];
    }
    try {
      const existingIssueIds = allExistingIssueIds.map(String);
      const results = await resolved.provider.definition.getNewIssuesForBacklog(
        cfg.pluginConfig,
        resolved.http,
        { existingIssueIds },
      );
      const existingIds = new Set(existingIssueIds);
      const isAwaitingLink = await this._getIsAwaitingLink();
      const newIssues = results.filter(
        (r) => !existingIds.has(r.id) && !isAwaitingLink(r),
      );
      // The import adds a batch concurrently, so a child whose parent is new in
      // the same batch finds no parent task and lands at top level. Defer it:
      // the next poll nests it under the parent, which exists by then.
      const newIds = new Set(newIssues.map((r) => r.id));
      return newIssues.filter(
        (r) => !(typeof r.parentId === 'string' && newIds.has(r.parentId)),
      );
    } catch (e) {
      PluginLog.err(
        `[PluginIssueAdapter] getNewIssuesToAddToBacklog failed for ${cfg.issueProviderKey}:`,
        e,
      );
      this._snackService.open({
        type: 'ERROR',
        msg: `Backlog import failed for ${resolved.provider.name}`,
      });
      return [];
    }
  }

  // --- Private helpers ---

  /**
   * An issue created for a task is linked by that task, but only once the create
   * round-trip finishes, and on other devices once the link op syncs in.
   * Importing it in between would add a second task for the same issue.
   */
  private async _getIsAwaitingLink(): Promise<
    (r: { createdForTaskId?: unknown }) => boolean
  > {
    const isSyncEnabled = !!this._globalConfigService.sync()?.isEnabled;
    const taskEntities = await firstValueFrom(this._store.select(selectTaskEntities));
    return (r) =>
      typeof r.createdForTaskId === 'string' &&
      !!r.createdForTaskId &&
      (isSyncEnabled || !!taskEntities[r.createdForTaskId]);
  }

  private _asPluginCfg(cfg: unknown): IssueProviderPluginType | undefined {
    const candidate = cfg as unknown as Record<string, unknown>;
    if (
      typeof candidate['pluginId'] !== 'string' ||
      typeof candidate['issueProviderKey'] !== 'string' ||
      typeof candidate['pluginConfig'] !== 'object' ||
      candidate['pluginConfig'] === null
    ) {
      return undefined;
    }
    return cfg as unknown as IssueProviderPluginType;
  }

  private _toFreshData(
    task: Task,
    issue: PluginIssue,
    cfg: IssueProviderPluginType,
    resolved: { provider: RegisteredPluginIssueProvider },
  ): { taskChanges: Partial<Task>; issue: IssueData; issueTitle: string } | null {
    // Check if the issue state indicates remote deletion
    const deletedStates = resolved.provider.definition.deletedStates;
    if (deletedStates?.length && issue.state) {
      const stateLower = issue.state.toLowerCase();
      if (deletedStates.some((s) => s.toLowerCase() === stateLower)) {
        this._handleRemoteDeletion(task);
        return null;
      }
    }

    const isUpdated =
      issue.lastUpdated != null &&
      (resolved.provider.definition.isLastUpdatedOpaque
        ? issue.lastUpdated !== task.issueLastUpdated
        : issue.lastUpdated > (task.issueLastUpdated || 0));
    if (isUpdated) {
      // Compute sync values once and pass through to avoid redundant calls
      const issueLastSyncedValues = this._extractBaselineSyncValues(
        resolved.provider.definition,
        issue,
        cfg,
        task.issueLastSyncedValues,
      );

      // _buildBaseIssueTask emits content fields — title, isDone, and a due
      // date when the issue carries one — straight from the raw issue. Two
      // of them must not survive into a refresh:
      //
      // A field mapping declares OWNERSHIP of its task field. Where one
      // exists, _applyFieldMappingPull is the only writer, because it alone
      // honours the per-field sync direction and "the remote changed this
      // since the last sync". Letting base through underneath it is what
      // overwrote a field the user had set to `off`/`pushOnly` — and with the
      // RAW value, skipping the mapping's toTaskValue, so a GitHub title also
      // lost the `#123 ` prefix it had before. Where NO mapping exists there
      // is no direction to violate, so base stays the fallback and the task
      // keeps following the issue as it always has.
      //
      // Due dates are dropped either way: they are set on task creation and
      // never re-pulled, so a refresh cannot reschedule what the user has
      // planned. Same rule as BaseIssueProviderService.getFreshDataForIssueTask.
      const baseTaskData: MutableTaskChanges = this._buildBaseIssueTask(
        issue,
        resolved.provider.definition.doneStates,
      );
      delete baseTaskData.dueDay;
      delete baseTaskData.dueWithTime;
      // local bookkeeping of time already submitted (finish-day worklog);
      // the issue carries no such data, so a refresh must not reset it
      delete baseTaskData.issueTimeTracked;
      // Completion is only re-pulled from a provider that declares what done
      // means. Without doneStates the default word list is a guess, and a
      // calendar's 'confirmed' would reopen a task the user completed (#9905);
      // no state means the issue says nothing about done-ness (e.g. Redmine).
      if (!issue.state || !resolved.provider.definition.doneStates?.length) {
        delete baseTaskData.isDone;
      }
      for (const mapping of resolved.provider.definition.fieldMappings ?? []) {
        delete baseTaskData[mapping.taskField];
      }

      // Apply field mappings to pull changes from issue to task
      const fieldChanges = this._applyFieldMappingPull(
        resolved.provider,
        issueLastSyncedValues,
        task,
        cfg,
        issue,
      );

      return {
        taskChanges: {
          ...baseTaskData,
          ...fieldChanges,
          issueWasUpdated: true,
          issueLastSyncedValues,
        },
        issue,
        issueTitle: issue.title,
      };
    }

    // Even when `lastUpdated` did not move upstream, a pullable tagIds mapping
    // that has no baseline yet (e.g. the user switched Tags from Off to Pull
    // after linking tasks) needs its initial tags backfilled and baseline seeded
    // (#12205).
    const fieldMappings = resolved.provider.definition.fieldMappings;
    if (!fieldMappings?.length) {
      return null;
    }
    const twoWaySync = (cfg.pluginConfig?.['twoWaySync'] as Record<string, string>) ?? {};
    const lastSyncedValues = task.issueLastSyncedValues ?? {};
    const unseededTagMappings = fieldMappings.filter((mapping) => {
      if (mapping.taskField !== 'tagIds') {
        return false;
      }
      const directionMapping = getSyncDirectionMapping(mapping, fieldMappings);
      const dir =
        twoWaySync[directionMapping.taskField] ?? directionMapping.defaultDirection;
      return (
        (dir === 'pullOnly' || dir === 'both') &&
        !Object.prototype.hasOwnProperty.call(lastSyncedValues, mapping.issueField)
      );
    });
    if (!unseededTagMappings.length) {
      return null;
    }
    const freshSyncValues = extractPluginSyncValues(
      resolved.provider.definition,
      issue,
      twoWaySync,
    );
    const seedableTagMappings = unseededTagMappings.filter((mapping) =>
      Object.prototype.hasOwnProperty.call(freshSyncValues, mapping.issueField),
    );
    if (!seedableTagMappings.length) {
      return null;
    }
    const seededSyncValues: Record<string, unknown> = { ...lastSyncedValues };
    let backfilledTagIds: string[] | undefined;
    for (const mapping of seedableTagMappings) {
      const freshValue = freshSyncValues[mapping.issueField];
      seededSyncValues[mapping.issueField] = freshValue;
      const merged = this._backfillInitialTagIds(mapping, freshValue, task, cfg, issue);
      if (merged) {
        backfilledTagIds = backfilledTagIds
          ? unique([...backfilledTagIds, ...merged])
          : merged;
      }
    }
    return {
      taskChanges: {
        ...(backfilledTagIds ? { tagIds: backfilledTagIds } : {}),
        issueLastSyncedValues: seededSyncValues,
      },
      issue,
      issueTitle: issue.title,
    };
  }

  private _resolve(cfg: IssueProviderPluginType):
    | {
        provider: RegisteredPluginIssueProvider;
        http: PluginHttp;
      }
    | undefined {
    const provider = this._registry.getProvider(cfg.issueProviderKey);
    if (!provider) {
      return undefined;
    }
    const pluginConfig = withPluginOAuthTokenKey(
      provider.pluginId,
      cfg.pluginConfig,
      cfg.id,
    );
    const http = this._pluginHttp.createHttpHelper(
      () => provider.definition.getHeaders(pluginConfig),
      { allowPrivateNetwork: provider.allowPrivateNetwork },
    );
    return { provider, http };
  }

  private async _getCfg(
    issueProviderId: string,
  ): Promise<IssueProviderPluginType | undefined> {
    try {
      const provider = await firstValueFrom(
        this._store.select(selectIssueProviderById(issueProviderId, null)),
      );
      if (!provider || !this._registry.hasProvider(provider.issueProviderKey)) {
        return undefined;
      }
      return provider as IssueProviderPluginType | undefined;
    } catch {
      return undefined;
    }
  }

  private _getIssueNumber(issue: PluginIssue): number | undefined {
    const n = (issue as { number?: unknown }).number;
    return typeof n === 'number' ? n : undefined;
  }

  /**
   * Maps issue fields onto task fields for the IMPORT path only, where there is
   * no local content to protect and every mapping applies. Refreshing an
   * existing task goes through `_applyFieldMappingPull` instead, which honours
   * the per-field sync direction.
   */
  private _extractTaskFieldsFromIssueWithSyncValues(
    issue: PluginIssue,
    provider: RegisteredPluginIssueProvider,
    syncValues: Record<string, unknown>,
  ): Record<string, unknown> {
    const issueRecord = issue as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    const ctx = { issueId: issue.id, issueNumber: this._getIssueNumber(issue) };

    const mappings = provider.definition.fieldMappings;
    if (!mappings?.length) {
      return {};
    }
    for (const mapping of mappings) {
      const issueValue =
        syncValues[mapping.issueField] ?? issueRecord[mapping.issueField];
      if (mapping.taskField === 'tagIds') {
        continue;
      }
      // A pull-only mapping owns its task field: null clears it, e.g. a todo
      // without a start date stays unscheduled instead of planned for today.
      if (mapping.isPullOnly) {
        const taskValue = mapping.toTaskValue(issueValue, ctx);
        if (taskValue !== undefined) {
          result[mapping.taskField] = taskValue;
        }
        continue;
      }
      if (issueValue == null) {
        continue;
      }
      const taskValue = mapping.toTaskValue(issueValue, ctx);
      if (taskValue != null) {
        result[mapping.taskField] = taskValue;
      }
    }
    return result;
  }

  private _getAddTaskDataForProvider(
    issueData: IssueDataReduced,
    provider: RegisteredPluginIssueProvider,
    syncValues: Record<string, unknown>,
  ): IssueTask {
    const data = issueData as PluginIssue;
    const base = this._buildBaseIssueTask(data, provider.definition.doneStates);
    const fieldValues = this._extractTaskFieldsFromIssueWithSyncValues(
      data,
      provider,
      syncValues,
    );
    return { ...base, ...fieldValues } as IssueTask;
  }

  // Only the add paths set related_to: a refresh must not re-parent a task.
  private _getParentRelation(issueData: IssueDataReduced): { related_to?: string } {
    const { id, parentId } = issueData as { id?: unknown; parentId?: unknown };
    return typeof parentId === 'string' && parentId && parentId !== id
      ? { related_to: parentId }
      : {};
  }

  private _buildBaseIssueTask(data: PluginIssue, doneStates?: string[]): IssueTask {
    const isDone = this._computeIsDone(data, doneStates);
    const raw = data as Record<string, unknown>;
    const dueWithTime =
      typeof raw['dueWithTime'] === 'number' ? (raw['dueWithTime'] as number) : undefined;
    const startMs =
      typeof raw['start'] === 'number' ? (raw['start'] as number) : undefined;

    return {
      title: data.title,
      issueId: data.id,
      issueWasUpdated: false,
      issueLastUpdated: data.lastUpdated ?? 0,
      issueAttachmentNr: 0,
      issuePoints: typeof data.points === 'number' ? data.points : undefined,
      issueTimeTracked: undefined,
      isDone,
      // never cleared by the issue: an estimate the remote drops stays on the task
      ...(typeof data.timeEstimate === 'number' && data.timeEstimate > 0
        ? { timeEstimate: data.timeEstimate }
        : {}),
      ...(dueWithTime != null
        ? { dueWithTime }
        : startMs != null
          ? { dueDay: getDbDateStr(startMs) }
          : {}),
    };
  }

  private _computeIsDone(issue: PluginIssue, doneStates?: string[]): boolean {
    const state = issue.state?.toLowerCase();
    if (!state) {
      return false;
    }
    return (doneStates ?? DEFAULT_DONE_STATES).some((s) => s.toLowerCase() === state);
  }

  // Only for an issue state the provider declares as deleted (`deletedStates`,
  // e.g. a cancelled calendar event): an explicit answer, unlike a 404.
  private _handleRemoteDeletion(requestedTask: Task): void {
    // Re-read synchronously from NgRx so a delayed response cannot delete or
    // warn about a task that was relinked while the provider request was in flight.
    this._taskService.getByIdOnce$(requestedTask.id).subscribe((currentTask) => {
      if (!currentTask || !this._isSameIssueLink(currentTask, requestedTask)) {
        return;
      }

      const hasTimeTracking = currentTask.timeSpent > 0;
      if (hasTimeTracking) {
        this._snackService.open({
          type: 'WARNING',
          msg: T.F.ISSUE.S.REMOTE_ISSUE_DELETED_WITH_TIME,
          translateParams: { taskTitle: currentTask.title },
          ico: 'delete_forever',
          actionStr: T.G.DELETE,
          actionFn: () => this._removeIfIssueStillMatches(currentTask),
        });
      } else {
        this._taskService.removeMultipleTasks([currentTask.id]);
        this._snackService.open({
          type: 'CUSTOM',
          msg: T.F.ISSUE.S.REMOTE_ISSUE_DELETED,
          translateParams: { taskTitle: currentTask.title },
          ico: 'delete_forever',
        });
      }
    });
  }

  private _warnIssuesNotFound(requestedTasks: Task[]): void {
    if (!requestedTasks.length) {
      return;
    }
    // Re-read from NgRx so a delayed response cannot warn about a task that was
    // relinked or deleted while the provider request was in flight.
    forkJoin(
      requestedTasks.map((task) => this._taskService.getByIdOnce$(task.id)),
    ).subscribe((currentTasks) => {
      const tasksToWarn = currentTasks.filter((currentTask, i) => {
        if (!currentTask || !this._isSameIssueLink(currentTask, requestedTasks[i])) {
          return false;
        }
        const key = `${currentTask.id}|${currentTask.issueProviderId}|${currentTask.issueId}`;
        if (this._notFoundWarnedKeys.has(key)) {
          return false;
        }
        this._notFoundWarnedKeys.add(key);
        return true;
      });

      if (tasksToWarn.length === 1) {
        const task = tasksToWarn[0];
        this._snackService.open({
          type: 'WARNING',
          msg: T.F.ISSUE.S.ISSUE_NOT_FOUND,
          translateParams: { taskTitle: task.title },
          actionStr: T.G.DELETE,
          actionFn: () => this._removeIfIssueStillMatches(task),
          // Sticky, so the "No update required" / "Updated data" snack that
          // follows a refresh cannot replace the only warning of this session.
          config: { duration: 0 },
        });
      } else if (tasksToWarn.length > 1) {
        // Many misses at once usually mean a wrong setting, not deleted
        // issues, so there is no bulk delete action.
        this._snackService.open({
          type: 'WARNING',
          msg: T.F.ISSUE.S.ISSUES_NOT_FOUND,
          translateParams: { nr: tasksToWarn.length },
        });
      }
    });
  }

  private _isSameIssueLink(currentTask: Task, requestedTask: Task): boolean {
    return (
      currentTask.issueId === requestedTask.issueId &&
      currentTask.issueProviderId === requestedTask.issueProviderId
    );
  }

  private _removeIfIssueStillMatches(requestedTask: Task): void {
    this._taskService.getByIdOnce$(requestedTask.id).subscribe((currentTask) => {
      if (currentTask && this._isSameIssueLink(currentTask, requestedTask)) {
        this._taskService.removeMultipleTasks([currentTask.id]);
      }
    });
  }

  private _mapLabelsToTagIds(labels: string[], shouldCreate: boolean): string[] {
    const allTags = this._tagService.tagsNoMyDayAndNoList();
    // Dedupe + track tags created in this call so a provider returning
    // duplicate labels (['bug','bug']) doesn't create duplicate tags — the
    // snapshot above is taken once and won't reflect addTag dispatches
    // inside the loop.
    const uniqueLabels = Array.from(new Set(labels));
    const createdByTitle = new Map<string, string>();
    const tagIds: string[] = [];
    for (const label of uniqueLabels) {
      const existing = allTags.find((t) => t.title === label);
      if (existing) {
        tagIds.push(existing.id);
      } else if (createdByTitle.has(label)) {
        tagIds.push(createdByTitle.get(label)!);
      } else if (shouldCreate) {
        const newId = this._tagService.addTag({ title: label });
        createdByTitle.set(label, newId);
        tagIds.push(newId);
      }
    }
    return tagIds;
  }

  private _extractBaselineSyncValues(
    definition: IssueProviderPluginDefinition,
    issue: PluginIssue,
    cfg: IssueProviderPluginType,
    previousSyncValues?: Record<string, unknown>,
  ): Record<string, unknown> {
    const twoWaySync = (cfg.pluginConfig?.['twoWaySync'] as Record<string, string>) ?? {};
    const result = extractPluginSyncValues(definition, issue, twoWaySync);
    const fieldMappings = definition.fieldMappings;
    if (!fieldMappings?.length || !previousSyncValues) {
      return result;
    }
    for (const mapping of fieldMappings) {
      if (mapping.taskField !== 'tagIds') {
        continue;
      }
      const directionMapping = getSyncDirectionMapping(mapping, fieldMappings);
      const dir =
        twoWaySync[directionMapping.taskField] ?? directionMapping.defaultDirection;
      if (
        dir === 'pushOnly' &&
        Object.prototype.hasOwnProperty.call(previousSyncValues, mapping.issueField)
      ) {
        result[mapping.issueField] = previousSyncValues[mapping.issueField];
      }
    }
    return result;
  }

  private _backfillInitialTagIds(
    mapping: PluginFieldMapping,
    freshValue: unknown,
    task: Task,
    cfg: IssueProviderPluginType,
    issue: PluginIssue,
  ): string[] | undefined {
    const ctx = {
      issueId: task.issueId!,
      issueNumber: this._getIssueNumber(issue),
    };
    const labels = sortTagLabels(
      freshValue != null ? mapping.toTaskValue(freshValue, ctx) : [],
    );
    if (labels.length === 0) {
      return undefined;
    }
    const isAutoCreateTags = !!(cfg.pluginConfig as Record<string, unknown>)?.[
      'isAutoCreateTags'
    ];
    const mappedTagIds = this._mapLabelsToTagIds(labels, isAutoCreateTags);
    const existingTagIds = task.tagIds ?? [];
    const merged = unique([...existingTagIds, ...mappedTagIds]);
    return merged.length !== existingTagIds.length ? merged : undefined;
  }

  private _extractInitialTagIds(
    provider: RegisteredPluginIssueProvider,
    syncValues: Record<string, unknown>,
    cfg: IssueProviderPluginType,
    issue: PluginIssue,
  ): string[] | undefined {
    const fieldMappings = provider.definition.fieldMappings;
    if (!fieldMappings?.length) {
      return undefined;
    }

    const twoWaySync = (cfg.pluginConfig?.['twoWaySync'] as Record<string, string>) ?? {};
    const ctx = {
      issueId: issue.id,
      issueNumber: this._getIssueNumber(issue),
    };
    const isAutoCreateTags = !!(cfg.pluginConfig as Record<string, unknown>)?.[
      'isAutoCreateTags'
    ];

    for (const mapping of fieldMappings) {
      const directionMapping = getSyncDirectionMapping(mapping, fieldMappings);
      const dir =
        twoWaySync[directionMapping.taskField] ?? directionMapping.defaultDirection;
      if (mapping.taskField !== 'tagIds' || (dir !== 'pullOnly' && dir !== 'both')) {
        continue;
      }

      const issueValue = syncValues[mapping.issueField];
      if (issueValue == null) {
        continue;
      }

      const labels = sortTagLabels(mapping.toTaskValue(issueValue, ctx));
      return this._mapLabelsToTagIds(labels, isAutoCreateTags);
    }

    return undefined;
  }

  private _applyFieldMappingPull(
    provider: RegisteredPluginIssueProvider,
    freshSyncValues: Record<string, unknown>,
    task: Task,
    cfg: IssueProviderPluginType,
    issue: PluginIssue,
  ): Partial<Task> {
    const fieldMappings = provider.definition.fieldMappings;
    if (!fieldMappings?.length) {
      return {};
    }

    const twoWaySync = (cfg.pluginConfig?.['twoWaySync'] as Record<string, string>) ?? {};
    const lastSyncedValues = task.issueLastSyncedValues ?? {};
    const ctx = {
      issueId: task.issueId!,
      issueNumber: this._getIssueNumber(issue),
    };
    const changes: Record<string, unknown> = {};

    for (const mapping of fieldMappings) {
      const directionMapping = getSyncDirectionMapping(mapping, fieldMappings);
      const dir =
        twoWaySync[directionMapping.taskField] ?? directionMapping.defaultDirection;
      if (dir !== 'pullOnly' && dir !== 'both') {
        continue;
      }

      const freshValue = freshSyncValues[mapping.issueField];
      const lastValue = lastSyncedValues[mapping.issueField];

      if (mapping.taskField === 'tagIds') {
        const hasBaseline = Object.prototype.hasOwnProperty.call(
          lastSyncedValues,
          mapping.issueField,
        );
        if (!hasBaseline) {
          const backfilledTagIds = this._backfillInitialTagIds(
            mapping,
            freshValue,
            task,
            cfg,
            issue,
          );
          if (backfilledTagIds) {
            changes.tagIds = backfilledTagIds;
          }
          continue;
        }
        const toLabels = (v: unknown): string[] => {
          const taskValue = v != null ? mapping.toTaskValue(v, ctx) : [];
          return sortTagLabels(taskValue);
        };
        const labels = toLabels(freshValue);
        const lastLabels = toLabels(lastValue);
        if (
          labels.length === lastLabels.length &&
          labels.every((l, i) => l === lastLabels[i])
        ) {
          continue;
        }
        const isAutoCreateTags = !!(cfg.pluginConfig as Record<string, unknown>)?.[
          'isAutoCreateTags'
        ];
        const tagIds = this._mapLabelsToTagIds(labels, isAutoCreateTags);
        changes.tagIds = tagIds;
        continue;
      }

      // Only pull if the issue value actually changed since last sync
      if (freshValue === lastValue) {
        continue;
      }

      const taskValue = mapping.toTaskValue(freshValue, ctx);
      // Search results can already contain display formatting (e.g. #42),
      // while getById returns the raw title. Compare the mapped values too
      // so that representation-only differences do not undo local edits.
      // A pull-only mapping owns its task field, as on import: a date moved
      // from one all-day value to another must still clear a local time.
      if (
        !mapping.isPullOnly &&
        lastValue !== undefined &&
        taskValue === mapping.toTaskValue(lastValue, ctx)
      ) {
        continue;
      }
      if (taskValue !== undefined) {
        changes[mapping.taskField] = taskValue;
        // Clear mutually exclusive fields (use null to explicitly unset)
        if (mapping.mutuallyExclusive) {
          for (const field of mapping.mutuallyExclusive) {
            changes[field] = null;
          }
        }
      }
    }

    return changes as Partial<Task>;
  }
}

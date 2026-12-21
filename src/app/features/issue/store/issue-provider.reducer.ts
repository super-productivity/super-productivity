import { createFeature, createReducer, on } from '@ngrx/store';
import { IssueProvider, IssueProviderState } from '../issue.model';
import { IssueProviderActions } from './issue-provider.actions';
import { createEntityAdapter, EntityAdapter } from '@ngrx/entity';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';

export const ISSUE_PROVIDER_FEATURE_KEY = 'issueProvider';

export const adapter: EntityAdapter<IssueProvider> = createEntityAdapter<IssueProvider>();

export const issueProviderInitialState: IssueProviderState = adapter.getInitialState({
  ids: [] as string[],
  // additional entity state properties
});

const toIdStr = (v: unknown): string =>
  typeof v === 'number' || typeof v === 'string' ? String(v) : '';

// TODO: Remove legacy field preservation after a few releases.
// selectedBoardTitle first so the tooltip/initials keep showing the board.
// Numeric ids become strings (plugin select values); the legacy transition
// toggle maps to pushing the done state.
const migrateNextcloudDeckProvider = (provider: Record<string, unknown>): IssueProvider =>
  ({
    ...provider,
    pluginId: 'nextcloud-deck-issue-provider',
    pluginConfig: {
      selectedBoardTitle: provider['selectedBoardTitle'] ?? '',
      nextcloudBaseUrl: provider['nextcloudBaseUrl'] ?? '',
      username: provider['username'] ?? '',
      password: provider['password'] ?? '',
      selectedBoardId: toIdStr(provider['selectedBoardId']),
      importStackIds: Array.isArray(provider['importStackIds'])
        ? provider['importStackIds'].map(toIdStr)
        : [],
      doneStackId: toIdStr(provider['doneStackId']),
      filterByAssignee: provider['filterByAssignee'] ?? true,
      titleTemplate: provider['titleTemplate'] ?? '',
      twoWaySync: {
        isDone: provider['isTransitionIssuesEnabled'] ? 'both' : 'pullOnly',
        notes: 'pullOnly',
      },
    },
  }) as unknown as IssueProvider;

// TODO: Remove legacy field preservation after a few releases.
// project first so the tooltip/initials keep showing it. Tasks keep their
// issueId (`group/repo#iid`) and issueTimeTracked, so already submitted time
// is not offered again by the finish-day worklog dialog.
const migrateGitlabProvider = (provider: Record<string, unknown>): IssueProvider =>
  ({
    ...provider,
    pluginId: 'gitlab-issue-provider',
    pluginConfig: {
      project: provider['project'] ?? '',
      token: provider['token'] ?? '',
      gitlabBaseUrl: provider['gitlabBaseUrl'] ?? '',
      // the legacy project request sent no scope when unset, i.e. all issues
      scope: provider['scope'] || 'all',
      filterUsername: provider['filterUsername'] ?? '',
      filter: provider['filter'] ?? '',
      isSubmitWorklogOnFinishDay: provider['isEnableTimeTracking'] ?? false,
    },
  }) as unknown as IssueProvider;

// The legacy transitionConfig held 'DO_NOT', 'ALWAYS_ASK' or a status object.
// An unset or invalid option made the built-in show an error and then ask, so
// it maps to 'ALWAYS_ASK'.
const toOpenProjectTransitionOption = (isEnabled: unknown, option: unknown): string => {
  if (!isEnabled || option === 'DO_NOT') {
    return 'DO_NOT';
  }
  if (typeof option === 'object' && option !== null) {
    const statusId = toIdStr((option as Record<string, unknown>)['id']);
    if (statusId) {
      return statusId;
    }
  }
  return 'ALWAYS_ASK';
};

// '0'..'100' (the plugin's input value); a number or numeric string from the
// legacy slider, anything else is dropped.
const toProgressStr = (v: unknown): string | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100
    ? String(Math.round(n))
    : undefined;
};

// TODO: Remove legacy field preservation after a few releases.
// projectId first so the tooltip/initials keep showing it. Transitions are
// stored as status ids (plugin select values).
const migrateOpenProjectProvider = (provider: Record<string, unknown>): IssueProvider => {
  const transitionConfig = (provider['transitionConfig'] ?? {}) as Record<
    string,
    unknown
  >;
  const attachmentsMeta = (
    provider['metadata'] as { attachments?: { fileNamePrefix?: unknown } } | undefined
  )?.attachments;
  const progressOnDone = toProgressStr(provider['progressOnDone']);
  return {
    ...provider,
    pluginId: 'open-project-issue-provider',
    pluginConfig: {
      projectId: provider['projectId'] ?? '',
      host: provider['host'] ?? '',
      token: provider['token'] ?? '',
      // the legacy request sent no scope filter when unset, i.e. all work packages
      scope: provider['scope'] || 'all',
      isShowTimeTrackingDialog: provider['isShowTimeTrackingDialog'] ?? false,
      isShowTimeTrackingDialogForEachSubTask:
        provider['isShowTimeTrackingDialogForEachSubTask'] ?? false,
      ...(provider['timeTrackingDialogDefaultTime']
        ? { timeTrackingDialogDefaultTime: provider['timeTrackingDialogDefaultTime'] }
        : {}),
      transitionOnStart: toOpenProjectTransitionOption(
        provider['isTransitionIssuesEnabled'],
        transitionConfig['IN_PROGRESS'],
      ),
      transitionOnDone: toOpenProjectTransitionOption(
        provider['isTransitionIssuesEnabled'],
        transitionConfig['DONE'],
      ),
      isSetProgressOnTaskDone: provider['isSetProgressOnTaskDone'] ?? false,
      ...(progressOnDone ? { progressOnDone } : {}),
      ...(typeof attachmentsMeta?.fileNamePrefix === 'string' &&
      attachmentsMeta.fileNamePrefix
        ? { fileNamePrefix: attachmentsMeta.fileNamePrefix }
        : {}),
    },
  } as unknown as IssueProvider;
};

const SYNC_DIRECTIONS: ReadonlySet<unknown> = new Set([
  'off',
  'pullOnly',
  'pushOnly',
  'both',
]);
// Unset keeps the default; an unknown value neither pulled nor pushed before.
const toSyncDirection = (direction: unknown, fallback: string): string =>
  direction == null
    ? fallback
    : SYNC_DIRECTIONS.has(direction)
      ? (direction as string)
      : 'off';
const toConfigStr = (v: unknown): string => (typeof v === 'string' ? v : '');

// TODO: Remove legacy field preservation after a few releases.
// resourceName first so the tooltip/initials keep showing the calendar.
// Unset two-way sync directions keep the built-in defaults; its opt-in server
// writes map to the generic auto-create setting and the plugin's delete option.
const migrateCaldavProvider = (provider: Record<string, unknown>): IssueProvider => {
  const twoWaySync = (
    typeof provider['twoWaySync'] === 'object' && provider['twoWaySync'] !== null
      ? provider['twoWaySync']
      : {}
  ) as Record<string, unknown>;
  // Whole minutes, at least 1 as before: the plugin's field accepts digits only.
  const rawPollInterval = provider['pollIntervalMinutes'];
  const pollMinutes =
    typeof rawPollInterval === 'number' ||
    (typeof rawPollInterval === 'string' && rawPollInterval.trim() !== '')
      ? Number(rawPollInterval)
      : NaN;
  const pollIntervalMinutes =
    Number.isFinite(pollMinutes) && pollMinutes > 0
      ? Math.max(1, Math.round(pollMinutes))
      : undefined;
  return {
    ...provider,
    pluginId: 'caldav-issue-provider',
    pluginConfig: {
      resourceName: toConfigStr(provider['resourceName']),
      caldavUrl: toConfigStr(provider['caldavUrl']),
      username: toConfigStr(provider['username']),
      password: toConfigStr(provider['password']),
      categoryFilter: toConfigStr(provider['categoryFilter']),
      isAddSubTasks: provider['isAddSubTasks'] === true,
      ...(pollIntervalMinutes !== undefined ? { pollIntervalMinutes } : {}),
      isDeleteOnServer: twoWaySync['deleteOnServer'] === true,
      isAutoCreateIssues: twoWaySync['createOnServer'] === true,
      twoWaySync: {
        isDone: toSyncDirection(twoWaySync['isDone'], 'pullOnly'),
        title: toSyncDirection(twoWaySync['title'], 'pullOnly'),
        notes: toSyncDirection(twoWaySync['notes'], 'off'),
      },
    },
  } as unknown as IssueProvider;
};

// Plugin shape of a pre-plugin provider of a migrated key, or undefined when it
// needs none. Pure and idempotent (a provider with a pluginConfig is left
// alone), so applying it on every write path keeps replay deterministic.
const migrateLegacyProvider = (
  provider: Record<string, unknown> | undefined,
): IssueProvider | undefined => {
  if (!provider || provider['pluginConfig']) {
    return undefined;
  }
  switch (provider['issueProviderKey']) {
    case 'GITHUB': {
      // TODO: Remove legacy field preservation after a few releases (added v17.3).
      // Spread original provider so legacy fields (repo, token, etc.) survive
      // for older clients that haven't upgraded yet.
      return {
        ...provider,
        pluginId: 'github-issue-provider',
        pluginConfig: {
          repo: provider['repo'] ?? '',
          token: provider['token'] ?? '',
          filterUsername: provider['filterUsernameForIssueUpdates'] ?? '',
          backlogQuery: provider['backlogQuery'] ?? '',
          twoWaySync: provider['twoWaySync'] ?? {},
          isAutoCreateIssues: provider['isAutoCreateIssues'] ?? false,
        },
      } as unknown as IssueProvider;
    }
    case 'CLICKUP': {
      const teamIds = provider['teamIds'] as string[] | undefined;
      // TODO: Remove legacy field preservation after a few releases.
      // Spread original provider so legacy fields (apiKey, teamIds, etc.) survive
      // for older clients that haven't upgraded yet.
      return {
        ...provider,
        pluginId: 'clickup-issue-provider',
        pluginConfig: {
          apiKey: provider['apiKey'] ?? '',
          teamIds: teamIds?.length ? teamIds.join(',') : '',
          userId: provider['userId'] != null ? String(provider['userId']) : '',
        },
      } as unknown as IssueProvider;
    }
    case 'GITEA': {
      // TODO: Remove legacy field preservation after a few releases.
      // Spread original provider so legacy fields (host, token, etc.) survive
      // for older clients that haven't upgraded yet.
      return {
        ...provider,
        pluginId: 'gitea-issue-provider',
        pluginConfig: {
          host: provider['host'] ?? '',
          token: provider['token'] ?? '',
          repoFullname: provider['repoFullname'] ?? '',
          scope: provider['scope'] ?? 'created-by-me',
          filterLabels: provider['filterLabels'] ?? '',
          excludeLabels: provider['excludeLabels'] ?? '',
        },
      } as unknown as IssueProvider;
    }
    case 'LINEAR': {
      // TODO: Remove legacy field preservation after a few releases.
      // Spread original provider so legacy fields (apiKey, teamId, etc.) survive
      // for older clients that haven't upgraded yet.
      return {
        ...provider,
        pluginId: 'linear-issue-provider',
        pluginConfig: {
          apiKey: provider['apiKey'] ?? '',
          teamId: provider['teamId'] ?? '',
          projectId: provider['projectId'] ?? '',
        },
      } as unknown as IssueProvider;
    }
    case 'TRELLO': {
      // TODO: Remove legacy field preservation after a few releases.
      // Spread original provider so legacy fields (apiKey, token, boardId, etc.)
      // survive for older clients that haven't upgraded yet. boardName is listed
      // first so the provider tooltip/initials (which show the first non-secret
      // config string) keep displaying the board name.
      return {
        ...provider,
        pluginId: 'trello-issue-provider',
        pluginConfig: {
          boardName: provider['boardName'] ?? '',
          apiKey: provider['apiKey'] ?? '',
          token: provider['token'] ?? '',
          boardId: provider['boardId'] ?? '',
          filterUsername: provider['filterUsername'] ?? '',
        },
      } as unknown as IssueProvider;
    }
    case 'AZURE_DEVOPS': {
      // TODO: Remove legacy field preservation after a few releases.
      // Spread original provider so legacy fields (host, token, project, etc.)
      // survive for older clients that haven't upgraded yet. project is listed
      // first so the provider tooltip/initials (which show the first non-secret
      // config string) keep displaying the project name.
      return {
        ...provider,
        pluginId: 'azure-devops-issue-provider',
        pluginConfig: {
          project: provider['project'] ?? '',
          host: provider['host'] ?? '',
          token: provider['token'] ?? '',
          organization: provider['organization'] ?? '',
          scope: provider['scope'] ?? 'assigned-to-me',
          autoImportLimit: provider['autoImportLimit'] ?? 50,
        },
      } as unknown as IssueProvider;
    }
    case 'REDMINE': {
      // TODO: Remove legacy field preservation after a few releases.
      // projectId first so the tooltip/initials keep showing it.
      return {
        ...provider,
        pluginId: 'redmine-issue-provider',
        pluginConfig: {
          projectId: provider['projectId'] ?? '',
          host: provider['host'] ?? '',
          api_key: provider['api_key'] ?? '',
          // an unset legacy scope applied no filter; don't narrow it to assigned-to-me
          scope: provider['scope'] || 'all',
          isShowTimeTrackingDialog: provider['isShowTimeTrackingDialog'] ?? false,
          isShowTimeTrackingDialogForEachSubTask:
            provider['isShowTimeTrackingDialogForEachSubTask'] ?? false,
          ...(provider['timeTrackingDialogDefaultTime']
            ? {
                timeTrackingDialogDefaultTime: provider['timeTrackingDialogDefaultTime'],
              }
            : {}),
        },
      } as unknown as IssueProvider;
    }
    case 'GITLAB': {
      return migrateGitlabProvider(provider);
    }
    case 'NEXTCLOUD_DECK': {
      return migrateNextcloudDeckProvider(provider);
    }
    case 'OPEN_PROJECT': {
      return migrateOpenProjectProvider(provider);
    }
    case 'CALDAV': {
      return migrateCaldavProvider(provider);
    }
  }
  return undefined;
};

// Migrates the given providers of the state where needed. Runs on the merged
// result, not the action payload: an upsert of a legacy payload onto a migrated
// provider keeps its pluginConfig. Providers can arrive unmigrated after
// loadAllData: replayed tail ops at boot, or ops synced from released clients.
const withPluginShape = (
  state: IssueProviderState,
  ids: readonly (string | number)[],
): IssueProviderState => {
  let entities: IssueProviderState['entities'] | undefined;
  for (const id of ids) {
    const migrated = migrateLegacyProvider(
      state.entities[id] as unknown as Record<string, unknown> | undefined,
    );
    if (migrated) {
      entities = entities ?? { ...state.entities };
      entities[id] = migrated;
    }
  }
  return entities ? { ...state, entities } : state;
};

export const issueProviderReducer = createReducer(
  issueProviderInitialState,

  // META ACTIONS
  // ------------
  on(loadAllData, (oldState, { appDataComplete }) => {
    if (!appDataComplete.issueProvider) {
      return oldState;
    }
    const state = appDataComplete.issueProvider;
    return withPluginShape(state, state.ids);
  }),
  on(TaskSharedActions.deleteProject, (state, { projectId }) =>
    adapter.updateMany(
      state.ids
        .map((id) => state.entities[id])
        .filter((ip) => ip?.defaultProjectId === projectId)
        .map((ip) => ({ id: ip!.id, changes: { defaultProjectId: null } })),
      state,
    ),
  ),
  on(TaskSharedActions.deleteIssueProvider, (state, { issueProviderId }) =>
    adapter.removeOne(issueProviderId, state),
  ),
  on(TaskSharedActions.deleteIssueProviders, (state, { ids }) =>
    adapter.removeMany(ids, state),
  ),
  // -----------

  on(IssueProviderActions.addIssueProvider, (state, action) =>
    withPluginShape(adapter.addOne(action.issueProvider, state), [
      action.issueProvider.id,
    ]),
  ),
  on(IssueProviderActions.upsertIssueProvider, (state, action) =>
    withPluginShape(adapter.upsertOne(action.issueProvider, state), [
      action.issueProvider.id,
    ]),
  ),
  on(IssueProviderActions.addIssueProviders, (state, action) =>
    withPluginShape(
      adapter.addMany(action.issueProviders, state),
      action.issueProviders.map((ip) => ip.id),
    ),
  ),
  on(IssueProviderActions.upsertIssueProviders, (state, action) =>
    withPluginShape(
      adapter.upsertMany(action.issueProviders, state),
      action.issueProviders.map((ip) => ip.id),
    ),
  ),
  on(IssueProviderActions.updateIssueProvider, (state, action) =>
    withPluginShape(adapter.updateOne(action.issueProvider, state), [
      action.issueProvider.id,
    ]),
  ),
  on(IssueProviderActions.updateIssueProviders, (state, action) =>
    withPluginShape(
      adapter.updateMany(action.issueProviders, state),
      action.issueProviders.map((u) => u.id),
    ),
  ),
  on(IssueProviderActions.loadIssueProviders, (state, action) => {
    const loaded = adapter.setAll(action.issueProviders, state);
    return withPluginShape(loaded, loaded.ids);
  }),

  on(IssueProviderActions.sortIssueProvidersFirst, (state, action) => ({
    ...state,
    ids: [...action.ids, ...state.ids.filter((id) => !action.ids.includes(id))],
  })),

  on(IssueProviderActions.clearIssueProviders, (state) => adapter.removeAll(state)),
);

export const issueProvidersFeature = createFeature({
  name: ISSUE_PROVIDER_FEATURE_KEY,
  reducer: issueProviderReducer,
  extraSelectors: ({ selectIssueProviderState }) => ({
    ...adapter.getSelectors(selectIssueProviderState),
  }),
});

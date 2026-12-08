import {
  issueProviderReducer,
  issueProviderInitialState,
} from './issue-provider.reducer';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { AppDataComplete } from '../../../op-log/model/model-config';
import { IssueProvider, IssueProviderState } from '../issue.model';
import { IssueProviderActions } from './issue-provider.actions';
import frozen from '../../../op-log/validation/test-fixtures/frozen-state-v18.15.json';

const loadWith = (entities: Record<string, unknown>): ReturnType<typeof loadAllData> =>
  loadAllData({
    appDataComplete: {
      issueProvider: {
        ids: Object.keys(entities),
        entities,
      } as unknown as IssueProviderState,
    } as AppDataComplete,
  });

describe('issueProviderReducer loadAllData migration', () => {
  describe('GITEA → gitea-issue-provider', () => {
    const legacyGitea = {
      id: 'gp1',
      issueProviderKey: 'GITEA',
      isEnabled: true,
      host: 'https://gitea.example.com',
      token: 'tok123',
      repoFullname: 'me/repo',
      scope: 'assigned-to-me',
      filterLabels: 'bug',
      excludeLabels: 'wontfix',
    };

    it('moves connection fields into pluginConfig and sets pluginId', () => {
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ gp1: legacyGitea }),
      );
      const migrated = state.entities['gp1'] as unknown as Record<string, unknown>;
      expect(migrated['pluginId']).toBe('gitea-issue-provider');
      expect(migrated['pluginConfig']).toEqual({
        host: 'https://gitea.example.com',
        token: 'tok123',
        repoFullname: 'me/repo',
        scope: 'assigned-to-me',
        filterLabels: 'bug',
        excludeLabels: 'wontfix',
      });
    });

    it('preserves legacy top-level fields for older clients', () => {
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ gp1: legacyGitea }),
      );
      const migrated = state.entities['gp1'] as unknown as Record<string, unknown>;
      expect(migrated['host']).toBe('https://gitea.example.com');
      expect(migrated['repoFullname']).toBe('me/repo');
      expect(migrated['issueProviderKey']).toBe('GITEA');
    });

    it('defaults scope when missing', () => {
      const noScope: Record<string, unknown> = { ...legacyGitea };
      delete noScope['scope'];
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ gp1: noScope }),
      );
      const migrated = state.entities['gp1'] as unknown as Record<string, unknown>;
      expect((migrated['pluginConfig'] as Record<string, unknown>)['scope']).toBe(
        'created-by-me',
      );
    });

    it('is idempotent — already-migrated providers are left untouched', () => {
      const already = {
        ...legacyGitea,
        pluginId: 'gitea-issue-provider',
        pluginConfig: { host: 'x', token: 'y', repoFullname: 'a/b' },
      };
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ gp1: already }),
      );
      expect(state.entities['gp1'] as unknown).toBe(already);
    });
  });

  describe('LINEAR → linear-issue-provider', () => {
    const legacyLinear = {
      id: 'lp1',
      issueProviderKey: 'LINEAR',
      isEnabled: true,
      apiKey: 'lin_key',
      teamId: 'team-1',
      projectId: 'proj-1',
    };

    it('moves connection fields into pluginConfig and sets pluginId', () => {
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ lp1: legacyLinear }),
      );
      const migrated = state.entities['lp1'] as unknown as Record<string, unknown>;
      expect(migrated['pluginId']).toBe('linear-issue-provider');
      expect(migrated['pluginConfig']).toEqual({
        apiKey: 'lin_key',
        teamId: 'team-1',
        projectId: 'proj-1',
      });
    });

    it('defaults optional team/project to empty strings', () => {
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ lp1: { id: 'lp1', issueProviderKey: 'LINEAR', apiKey: 'k' } }),
      );
      const cfg = (state.entities['lp1'] as unknown as Record<string, unknown>)[
        'pluginConfig'
      ] as Record<string, unknown>;
      expect(cfg).toEqual({ apiKey: 'k', teamId: '', projectId: '' });
    });
  });

  describe('TRELLO → trello-issue-provider', () => {
    const legacyTrello = {
      id: 'tp1',
      issueProviderKey: 'TRELLO',
      isEnabled: true,
      apiKey: 'trello_key',
      token: 'trello_token',
      boardId: 'board-123',
      boardName: 'My Board',
      filterUsername: 'johndoe',
    };

    it('moves connection fields into pluginConfig and sets pluginId', () => {
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ tp1: legacyTrello }),
      );
      const migrated = state.entities['tp1'] as unknown as Record<string, unknown>;
      expect(migrated['pluginId']).toBe('trello-issue-provider');
      expect(migrated['pluginConfig']).toEqual({
        boardName: 'My Board',
        apiKey: 'trello_key',
        token: 'trello_token',
        boardId: 'board-123',
        filterUsername: 'johndoe',
      });
    });

    it('preserves legacy top-level fields for older clients', () => {
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ tp1: legacyTrello }),
      );
      const migrated = state.entities['tp1'] as unknown as Record<string, unknown>;
      expect(migrated['boardId']).toBe('board-123');
      expect(migrated['boardName']).toBe('My Board');
      expect(migrated['issueProviderKey']).toBe('TRELLO');
    });

    it('defaults optional board/username fields to empty strings', () => {
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({
          tp1: { id: 'tp1', issueProviderKey: 'TRELLO', apiKey: 'k', token: 't' },
        }),
      );
      const cfg = (state.entities['tp1'] as unknown as Record<string, unknown>)[
        'pluginConfig'
      ] as Record<string, unknown>;
      expect(cfg).toEqual({
        boardName: '',
        apiKey: 'k',
        token: 't',
        boardId: '',
        filterUsername: '',
      });
    });

    it('is idempotent — already-migrated providers are left untouched', () => {
      const already = {
        ...legacyTrello,
        pluginId: 'trello-issue-provider',
        pluginConfig: { apiKey: 'x', token: 'y', boardId: 'z' },
      };
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ tp1: already }),
      );
      expect(state.entities['tp1'] as unknown).toBe(already);
    });
  });

  describe('AZURE_DEVOPS → azure-devops-issue-provider', () => {
    const legacyAzure = {
      id: 'ap1',
      issueProviderKey: 'AZURE_DEVOPS',
      isEnabled: true,
      host: 'https://dev.azure.com/my-org',
      token: 'azure_pat',
      organization: 'my-org',
      project: 'My Project',
      scope: 'created-by-me',
      autoImportLimit: 100,
    };

    it('moves connection fields into pluginConfig and sets pluginId', () => {
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ ap1: legacyAzure }),
      );
      const migrated = state.entities['ap1'] as unknown as Record<string, unknown>;
      expect(migrated['pluginId']).toBe('azure-devops-issue-provider');
      expect(migrated['pluginConfig']).toEqual({
        project: 'My Project',
        host: 'https://dev.azure.com/my-org',
        token: 'azure_pat',
        organization: 'my-org',
        scope: 'created-by-me',
        autoImportLimit: 100,
      });
    });

    it('preserves legacy top-level fields for older clients', () => {
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ ap1: legacyAzure }),
      );
      const migrated = state.entities['ap1'] as unknown as Record<string, unknown>;
      expect(migrated['host']).toBe('https://dev.azure.com/my-org');
      expect(migrated['project']).toBe('My Project');
      expect(migrated['issueProviderKey']).toBe('AZURE_DEVOPS');
    });

    it('defaults optional scope/limit/org fields', () => {
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({
          ap1: {
            id: 'ap1',
            issueProviderKey: 'AZURE_DEVOPS',
            host: 'https://dev.azure.com/o',
            project: 'P',
            token: 't',
          },
        }),
      );
      const cfg = (state.entities['ap1'] as unknown as Record<string, unknown>)[
        'pluginConfig'
      ] as Record<string, unknown>;
      expect(cfg).toEqual({
        project: 'P',
        host: 'https://dev.azure.com/o',
        token: 't',
        organization: '',
        scope: 'assigned-to-me',
        autoImportLimit: 50,
      });
    });

    it('is idempotent — already-migrated providers are left untouched', () => {
      const already = {
        ...legacyAzure,
        pluginId: 'azure-devops-issue-provider',
        pluginConfig: { project: 'P', host: 'h', token: 't' },
      };
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ ap1: already }),
      );
      expect(state.entities['ap1'] as unknown).toBe(already);
    });
  });

  describe('REDMINE → redmine-issue-provider', () => {
    const legacyRedmine = {
      id: 'rp1',
      issueProviderKey: 'REDMINE',
      isEnabled: true,
      host: 'https://redmine.example.com',
      api_key: 'key',
      projectId: 'proj',
      scope: 'created-by-me',
      isShowTimeTrackingDialog: true,
      isShowTimeTrackingDialogForEachSubTask: true,
      timeTrackingDialogDefaultTime: 'TimeToday',
    };
    const migrate = (provider: unknown): Record<string, unknown> =>
      issueProviderReducer(issueProviderInitialState, loadWith({ rp1: provider }))
        .entities['rp1'] as unknown as Record<string, unknown>;

    it('moves connection and time tracking fields into pluginConfig', () => {
      const migrated = migrate(legacyRedmine);
      expect(migrated['pluginId']).toBe('redmine-issue-provider');
      expect(migrated['pluginConfig']).toEqual({
        projectId: 'proj',
        host: 'https://redmine.example.com',
        api_key: 'key',
        scope: 'created-by-me',
        isShowTimeTrackingDialog: true,
        isShowTimeTrackingDialogForEachSubTask: true,
        timeTrackingDialogDefaultTime: 'TimeToday',
      });
      expect(migrated['host']).toBe('https://redmine.example.com');
    });

    it('defaults missing optional fields', () => {
      const migrated = migrate({ id: 'rp1', issueProviderKey: 'REDMINE', host: 'h' });
      expect(migrated['pluginConfig']).toEqual({
        projectId: '',
        host: 'h',
        api_key: '',
        scope: 'all',
        isShowTimeTrackingDialog: false,
        isShowTimeTrackingDialogForEachSubTask: false,
      });
    });
  });

  describe('GITLAB → gitlab-issue-provider', () => {
    const legacyGitlab = {
      id: 'gl1',
      issueProviderKey: 'GITLAB',
      isEnabled: true,
      project: 'group/repo',
      token: 'tok',
      gitlabBaseUrl: 'https://gitlab.example.com',
      scope: 'assigned-to-me',
      filterUsername: 'me',
      filter: 'labels=bug',
      isEnableTimeTracking: true,
    };
    const migrate = (provider: unknown): Record<string, unknown> =>
      issueProviderReducer(issueProviderInitialState, loadWith({ gl1: provider }))
        .entities['gl1'] as unknown as Record<string, unknown>;

    it('moves fields into pluginConfig and keeps the finish-day worklog opt-in', () => {
      const migrated = migrate(legacyGitlab);
      expect(migrated['pluginId']).toBe('gitlab-issue-provider');
      expect(migrated['pluginConfig']).toEqual({
        project: 'group/repo',
        token: 'tok',
        gitlabBaseUrl: 'https://gitlab.example.com',
        scope: 'assigned-to-me',
        filterUsername: 'me',
        filter: 'labels=bug',
        isSubmitWorklogOnFinishDay: true,
      });
      expect(migrated['project']).toBe('group/repo');
    });

    it('defaults missing optional fields', () => {
      const migrated = migrate({ id: 'gl1', issueProviderKey: 'GITLAB', project: 'g/r' });
      expect(migrated['pluginConfig']).toEqual({
        project: 'g/r',
        token: '',
        gitlabBaseUrl: '',
        scope: 'all',
        filterUsername: '',
        filter: '',
        isSubmitWorklogOnFinishDay: false,
      });
    });

    it('is idempotent — already-migrated providers are left untouched', () => {
      const already = { ...legacyGitlab, pluginId: 'x', pluginConfig: {} };
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ gl1: already }),
      );
      expect(state.entities['gl1'] as unknown).toBe(already);
    });
  });

  describe('NEXTCLOUD_DECK → nextcloud-deck-issue-provider', () => {
    const legacyDeck = {
      id: 'np1',
      issueProviderKey: 'NEXTCLOUD_DECK',
      isEnabled: true,
      nextcloudBaseUrl: 'https://cloud.example.com',
      username: 'me',
      password: 'pw',
      selectedBoardId: 7,
      selectedBoardTitle: 'Board',
      importStackIds: [1, 2],
      doneStackId: 3,
      isTransitionIssuesEnabled: true,
      filterByAssignee: false,
      titleTemplate: '{TITLE}',
      pollIntervalMinutes: 10,
    };
    const migrate = (provider: unknown): Record<string, unknown> =>
      issueProviderReducer(issueProviderInitialState, loadWith({ np1: provider }))
        .entities['np1'] as unknown as Record<string, unknown>;

    it('moves fields into pluginConfig with string ids and done-state push', () => {
      const migrated = migrate(legacyDeck);
      expect(migrated['pluginId']).toBe('nextcloud-deck-issue-provider');
      expect(migrated['pluginConfig']).toEqual({
        selectedBoardTitle: 'Board',
        nextcloudBaseUrl: 'https://cloud.example.com',
        username: 'me',
        password: 'pw',
        selectedBoardId: '7',
        importStackIds: ['1', '2'],
        doneStackId: '3',
        filterByAssignee: false,
        titleTemplate: '{TITLE}',
        twoWaySync: { isDone: 'both', notes: 'pullOnly' },
      });
      expect(migrated['selectedBoardId']).toBe(7);
    });

    it('keeps the legacy defaults for unset fields', () => {
      const migrated = migrate({ id: 'np1', issueProviderKey: 'NEXTCLOUD_DECK' });
      expect(migrated['pluginConfig']).toEqual(
        jasmine.objectContaining({
          selectedBoardId: '',
          importStackIds: [],
          doneStackId: '',
          filterByAssignee: true,
          twoWaySync: { isDone: 'pullOnly', notes: 'pullOnly' },
        }),
      );
    });

    it('is idempotent — already-migrated providers are left untouched', () => {
      const already = { ...legacyDeck, pluginId: 'x', pluginConfig: {} };
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ np1: already }),
      );
      expect(state.entities['np1'] as unknown).toBe(already);
    });
  });

  describe('OPEN_PROJECT → open-project-issue-provider', () => {
    const legacyOpenProject = {
      id: 'op1',
      issueProviderKey: 'OPEN_PROJECT',
      isEnabled: true,
      host: 'https://op.example.com',
      projectId: 'demo',
      token: 'tok',
      filterUsername: null,
      scope: 'assigned-to-me',
      isShowTimeTrackingDialog: true,
      isShowTimeTrackingDialogForEachSubTask: true,
      timeTrackingDialogDefaultTime: 'AllTime',
      isTransitionIssuesEnabled: true,
      isSetProgressOnTaskDone: true,
      progressOnDone: 100,
      transitionConfig: {
        IN_PROGRESS: { id: 7, name: 'In progress', _links: {} },
        DONE: 'ALWAYS_ASK',
      },
      availableTransitions: [],
      metadata: { attachments: { fileNamePrefix: 'sp' } },
    };
    const migrate = (provider: unknown): Record<string, unknown> =>
      issueProviderReducer(issueProviderInitialState, loadWith({ op1: provider }))
        .entities['op1'] as unknown as Record<string, unknown>;

    it('moves fields into pluginConfig with status ids as transitions', () => {
      const migrated = migrate(legacyOpenProject);
      expect(migrated['pluginId']).toBe('open-project-issue-provider');
      expect(migrated['pluginConfig']).toEqual({
        projectId: 'demo',
        host: 'https://op.example.com',
        token: 'tok',
        scope: 'assigned-to-me',
        isShowTimeTrackingDialog: true,
        isShowTimeTrackingDialogForEachSubTask: true,
        timeTrackingDialogDefaultTime: 'AllTime',
        transitionOnStart: '7',
        transitionOnDone: 'ALWAYS_ASK',
        isSetProgressOnTaskDone: true,
        progressOnDone: '100',
        fileNamePrefix: 'sp',
      });
      // legacy fields survive for clients that have not upgraded yet
      expect(migrated['host']).toBe('https://op.example.com');
      expect(migrated['transitionConfig']).toEqual(legacyOpenProject.transitionConfig);
    });

    it('turns transitions off when the legacy toggle was off', () => {
      const migrated = migrate({
        ...legacyOpenProject,
        isTransitionIssuesEnabled: false,
      });
      expect(migrated['pluginConfig']).toEqual(
        jasmine.objectContaining({
          transitionOnStart: 'DO_NOT',
          transitionOnDone: 'DO_NOT',
        }),
      );
    });

    it('asks for unset or invalid transitions, like the built-in did', () => {
      const migrated = migrate({
        ...legacyOpenProject,
        transitionConfig: { IN_PROGRESS: { name: 'no id' }, DONE: 'DO_NOT' },
      });
      expect(migrated['pluginConfig']).toEqual(
        jasmine.objectContaining({
          transitionOnStart: 'ALWAYS_ASK',
          transitionOnDone: 'DO_NOT',
        }),
      );
      const noCfg = migrate({ ...legacyOpenProject, transitionConfig: undefined });
      expect(noCfg['pluginConfig']).toEqual(
        jasmine.objectContaining({
          transitionOnStart: 'ALWAYS_ASK',
          transitionOnDone: 'ALWAYS_ASK',
        }),
      );
    });

    it('keeps a numeric string progress and drops an invalid one', () => {
      expect(
        migrate({ ...legacyOpenProject, progressOnDone: '80' })['pluginConfig'],
      ).toEqual(jasmine.objectContaining({ progressOnDone: '80' }));
      expect(
        (
          migrate({ ...legacyOpenProject, progressOnDone: 'abc' })[
            'pluginConfig'
          ] as Record<string, unknown>
        )['progressOnDone'],
      ).toBeUndefined();
    });

    it('defaults missing optional fields', () => {
      const migrated = migrate({
        id: 'op1',
        issueProviderKey: 'OPEN_PROJECT',
        projectId: 'demo',
        host: null,
        token: null,
        scope: null,
        metadata: undefined,
      });
      expect(migrated['pluginConfig']).toEqual({
        projectId: 'demo',
        host: '',
        token: '',
        scope: 'all',
        isShowTimeTrackingDialog: false,
        isShowTimeTrackingDialogForEachSubTask: false,
        transitionOnStart: 'DO_NOT',
        transitionOnDone: 'DO_NOT',
        isSetProgressOnTaskDone: false,
      });
    });

    it('is idempotent — already-migrated providers are left untouched', () => {
      const already = { ...legacyOpenProject, pluginId: 'x', pluginConfig: {} };
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ op1: already }),
      );
      expect(state.entities['op1'] as unknown).toBe(already);
    });
  });

  describe('CALDAV → caldav-issue-provider', () => {
    const legacyCaldav = {
      id: 'cd1',
      issueProviderKey: 'CALDAV',
      isEnabled: true,
      isAutoPoll: true,
      isAutoAddToBacklog: true,
      defaultProjectId: 'p1',
      caldavUrl: 'https://dav.example.com/remote.php/dav',
      resourceName: 'Tasks',
      username: 'me',
      password: 'pw',
      categoryFilter: 'sp',
      isAddSubTasks: true,
      pollIntervalMinutes: 5,
      twoWaySync: {
        isDone: 'both',
        title: 'pushOnly',
        notes: 'pullOnly',
        deleteOnServer: true,
        createOnServer: true,
      },
    };
    const migrate = (provider: unknown): Record<string, unknown> =>
      issueProviderReducer(issueProviderInitialState, loadWith({ cd1: provider }))
        .entities['cd1'] as unknown as Record<string, unknown>;

    it('moves every option into pluginConfig', () => {
      const migrated = migrate(legacyCaldav);
      expect(migrated['pluginId']).toBe('caldav-issue-provider');
      expect(migrated['pluginConfig']).toEqual({
        resourceName: 'Tasks',
        caldavUrl: 'https://dav.example.com/remote.php/dav',
        username: 'me',
        password: 'pw',
        categoryFilter: 'sp',
        isAddSubTasks: true,
        pollIntervalMinutes: 5,
        isDeleteOnServer: true,
        isAutoCreateIssues: true,
        twoWaySync: { isDone: 'both', title: 'pushOnly', notes: 'pullOnly' },
      });
      // resourceName stays the tooltip/initials source
      expect(Object.keys(migrated['pluginConfig'] as object)[0]).toBe('resourceName');
      // legacy and common fields survive for clients that have not upgraded yet
      expect(migrated['caldavUrl']).toBe(legacyCaldav.caldavUrl);
      expect(migrated['twoWaySync']).toEqual(legacyCaldav.twoWaySync);
      expect(migrated['isAutoAddToBacklog']).toBe(true);
      expect(migrated['defaultProjectId']).toBe('p1');
    });

    it('keeps the built-in defaults for a provider saved without options', () => {
      const migrated = migrate({
        id: 'cd1',
        issueProviderKey: 'CALDAV',
        isEnabled: true,
        caldavUrl: 'https://dav.example.com',
        resourceName: 'Tasks',
        username: 'me',
        password: 'pw',
        categoryFilter: null,
      });
      expect(migrated['pluginConfig']).toEqual({
        resourceName: 'Tasks',
        caldavUrl: 'https://dav.example.com',
        username: 'me',
        password: 'pw',
        categoryFilter: '',
        isAddSubTasks: false,
        isDeleteOnServer: false,
        isAutoCreateIssues: false,
        twoWaySync: { isDone: 'pullOnly', title: 'pullOnly', notes: 'off' },
      });
    });

    it('drops invalid values instead of carrying them over', () => {
      const migrated = migrate({
        ...legacyCaldav,
        caldavUrl: null,
        username: 42,
        pollIntervalMinutes: 'abc',
        twoWaySync: {
          isDone: 'sideways',
          title: null,
          deleteOnServer: 'yes',
          createOnServer: 1,
        },
      });
      expect(migrated['pluginConfig']).toEqual(
        jasmine.objectContaining({
          caldavUrl: '',
          username: '',
          isDeleteOnServer: false,
          isAutoCreateIssues: false,
          // an unknown direction acted as off; an unset one keeps the default
          twoWaySync: { isDone: 'off', title: 'pullOnly', notes: 'off' },
        }),
      );
      expect(
        (migrated['pluginConfig'] as Record<string, unknown>)['pollIntervalMinutes'],
      ).toBeUndefined();
      expect(
        (
          migrate({ ...legacyCaldav, pollIntervalMinutes: 0 })['pluginConfig'] as Record<
            string,
            unknown
          >
        )['pollIntervalMinutes'],
      ).toBeUndefined();
      const pluginConfigOf = (minutes: unknown): Record<string, unknown> =>
        migrate({ ...legacyCaldav, pollIntervalMinutes: minutes })[
          'pluginConfig'
        ] as Record<string, unknown>;
      // the plugin's field takes whole minutes only
      expect(pluginConfigOf(2.5)['pollIntervalMinutes']).toBe(3);
      // at least a minute, as the built-in clamped it
      expect(pluginConfigOf(0.2)['pollIntervalMinutes']).toBe(1);
      expect(pluginConfigOf('15')['pollIntervalMinutes']).toBe(15);
      expect(pluginConfigOf('')['pollIntervalMinutes']).toBeUndefined();
      expect(pluginConfigOf(-3)['pollIntervalMinutes']).toBeUndefined();
    });

    it('is idempotent — already-migrated providers are left untouched', () => {
      const already = { ...legacyCaldav, pluginId: 'x', pluginConfig: {} };
      const state = issueProviderReducer(
        issueProviderInitialState,
        loadWith({ cd1: already }),
      );
      expect(state.entities['cd1'] as unknown).toBe(already);
      const migratedOnce = migrate(legacyCaldav);
      expect(migrate(migratedOnce)).toBe(
        migratedOnce as unknown as Record<string, unknown>,
      );
    });
  });

  it('returns state unchanged when no legacy providers need migration', () => {
    const action = loadWith({
      jp1: { id: 'jp1', issueProviderKey: 'JIRA', isEnabled: true },
    });
    const state = issueProviderReducer(issueProviderInitialState, action);
    expect(state.entities['jp1']).toEqual(
      jasmine.objectContaining({ issueProviderKey: 'JIRA' }),
    );
    expect(
      (state.entities['jp1'] as unknown as Record<string, unknown>)['pluginConfig'],
    ).toBeUndefined();
  });
});

describe('issueProviderReducer migration on other write paths', () => {
  // a provider as a released client creates it, arriving after loadAllData:
  // replayed tail ops at boot, or an op synced from a released device
  const legacy = {
    id: 'op2',
    issueProviderKey: 'OPEN_PROJECT',
    isEnabled: true,
    host: 'https://op.example.com',
    projectId: 'demo',
    token: 'tok',
    scope: 'created-by-me',
  } as unknown as IssueProvider;
  const entity = (state: IssueProviderState, id = 'op2'): Record<string, unknown> =>
    state.entities[id] as unknown as Record<string, unknown>;

  it('migrates a provider added unmigrated', () => {
    const state = issueProviderReducer(
      issueProviderInitialState,
      IssueProviderActions.addIssueProvider({ issueProvider: legacy }),
    );
    expect(entity(state)['pluginId']).toBe('open-project-issue-provider');
    expect(entity(state)['pluginConfig']).toEqual(
      jasmine.objectContaining({
        host: 'https://op.example.com',
        projectId: 'demo',
        token: 'tok',
        scope: 'created-by-me',
      }),
    );
    // legacy fields stay for released clients
    expect(entity(state)['host']).toBe('https://op.example.com');
  });

  it('migrates providers added or upserted in bulk, of every migrated key', () => {
    const gitea = {
      id: 'g1',
      issueProviderKey: 'GITEA',
      isEnabled: true,
      host: 'https://gitea.example.com',
      token: 't',
      repoFullname: 'me/repo',
    } as unknown as IssueProvider;
    for (const action of [
      IssueProviderActions.addIssueProviders({ issueProviders: [legacy, gitea] }),
      IssueProviderActions.upsertIssueProviders({ issueProviders: [legacy, gitea] }),
      IssueProviderActions.loadIssueProviders({ issueProviders: [legacy, gitea] }),
    ]) {
      const state = issueProviderReducer(issueProviderInitialState, action);
      expect(entity(state)['pluginId'])
        .withContext(action.type)
        .toBe('open-project-issue-provider');
      expect(entity(state, 'g1')['pluginId'])
        .withContext(action.type)
        .toBe('gitea-issue-provider');
    }
  });

  it('keeps the pluginConfig of a migrated provider when a legacy payload is upserted onto it', () => {
    const migrated = issueProviderReducer(
      issueProviderInitialState,
      IssueProviderActions.addIssueProvider({ issueProvider: legacy }),
    );
    const pluginConfig = {
      ...(entity(migrated)['pluginConfig'] as Record<string, unknown>),
      transitionOnDone: '12',
    };
    const configured = issueProviderReducer(
      migrated,
      IssueProviderActions.updateIssueProvider({
        issueProvider: { id: 'op2', changes: { pluginConfig } as never },
      }),
    );

    const upserted = issueProviderReducer(
      configured,
      IssueProviderActions.upsertIssueProvider({
        issueProvider: { ...legacy, isEnabled: false } as IssueProvider,
      }),
    );
    expect(entity(upserted)['isEnabled']).toBe(false);
    expect(entity(upserted)['pluginConfig']).toEqual(pluginConfig);
  });

  it('migrates an unmigrated provider when it is updated', () => {
    // as left by an add replayed before this migration existed
    const unmigrated: IssueProviderState = {
      ids: ['op2'],
      entities: { op2: legacy },
    };
    const state = issueProviderReducer(
      unmigrated,
      IssueProviderActions.updateIssueProvider({
        issueProvider: { id: 'op2', changes: { token: 'rotated' } as never },
      }),
    );
    expect(entity(state)['pluginConfig']).toEqual(
      jasmine.objectContaining({ token: 'rotated' }),
    );
  });

  it('migrates a CalDAV provider synced from a released client', () => {
    const state = issueProviderReducer(
      issueProviderInitialState,
      IssueProviderActions.addIssueProvider({
        issueProvider: {
          id: 'cd2',
          issueProviderKey: 'CALDAV',
          isEnabled: true,
          caldavUrl: 'https://dav.example.com',
          resourceName: 'Tasks',
          username: 'me',
          password: 'pw',
          categoryFilter: null,
          twoWaySync: { createOnServer: true },
        } as unknown as IssueProvider,
      }),
    );
    expect(entity(state, 'cd2')['pluginConfig']).toEqual(
      jasmine.objectContaining({
        resourceName: 'Tasks',
        caldavUrl: 'https://dav.example.com',
        isAutoCreateIssues: true,
      }),
    );
  });

  it('leaves other providers and plugin providers untouched', () => {
    const plugin = {
      id: 'p1',
      issueProviderKey: 'plugin:x',
      isEnabled: true,
      pluginId: 'x',
      pluginConfig: { a: 1 },
    } as unknown as IssueProvider;
    const jira = {
      id: 'j1',
      issueProviderKey: 'JIRA',
      isEnabled: true,
    } as unknown as IssueProvider;
    const state = issueProviderReducer(
      issueProviderInitialState,
      IssueProviderActions.addIssueProviders({ issueProviders: [plugin, jira] }),
    );
    expect(state.entities['p1']).toBe(plugin);
    expect(state.entities['j1']).toBe(jira);
  });
});

describe('issueProviderReducer with the frozen v18.15 state', () => {
  // real on-disk shapes written by a released client
  it('gives every provider of a migrated key its plugin shape', () => {
    const migratedKeys = [
      'GITHUB',
      'CLICKUP',
      'GITEA',
      'LINEAR',
      'TRELLO',
      'AZURE_DEVOPS',
      'REDMINE',
      'NEXTCLOUD_DECK',
      'GITLAB',
      'OPEN_PROJECT',
      'CALDAV',
    ];
    const issueProvider = (frozen as unknown as { state: Record<string, unknown> }).state[
      'issueProvider'
    ] as IssueProviderState;
    const state = issueProviderReducer(
      issueProviderInitialState,
      loadAllData({ appDataComplete: { issueProvider } as AppDataComplete }),
    );

    const migrated = Object.values(state.entities)
      .map((p) => p as unknown as Record<string, unknown>)
      .filter((p) => migratedKeys.includes(p['issueProviderKey'] as string));
    expect(migrated.map((p) => p['issueProviderKey']).sort()).toEqual(
      [...migratedKeys].sort(),
    );
    for (const p of migrated) {
      expect(typeof p['pluginId'])
        .withContext(String(p['id']))
        .toBe('string');
      expect(p['pluginConfig']).withContext(String(p['id'])).toEqual(jasmine.any(Object));
    }
  });
});

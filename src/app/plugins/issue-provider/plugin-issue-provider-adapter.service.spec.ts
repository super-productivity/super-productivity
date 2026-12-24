import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Store } from '@ngrx/store';
import { of, throwError } from 'rxjs';
import { PluginIssueProviderAdapterService } from './plugin-issue-provider-adapter.service';
import { PluginIssueProviderRegistryService } from './plugin-issue-provider-registry.service';
import { PluginHttpService } from './plugin-http.service';
import {
  IssueProviderPluginDefinition,
  PluginFieldMapping,
  PluginHttp,
  PluginIssue,
  PluginSearchResult,
  RegisteredPluginIssueProvider,
} from './plugin-issue-provider.model';
import { IssueProviderPluginType } from '../../features/issue/issue.model';
import { IssueTask, Task } from '../../features/tasks/task.model';
import { TaskService } from '../../features/tasks/task.service';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { TagService } from '../../features/tag/tag.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { selectTaskEntities } from '../../features/tasks/store/task.selectors';

describe('PluginIssueProviderAdapterService', () => {
  let service: PluginIssueProviderAdapterService;
  let registrySpy: jasmine.SpyObj<PluginIssueProviderRegistryService>;
  let pluginHttpSpy: jasmine.SpyObj<PluginHttpService>;
  let storeSpy: jasmine.SpyObj<Store>;
  let snackSpy: jasmine.SpyObj<SnackService>;
  let taskServiceSpy: jasmine.SpyObj<TaskService>;
  let tagServiceSpy: jasmine.SpyObj<TagService>;
  let isSyncEnabled: boolean;

  const PLUGIN_KEY = 'plugin:test-plugin';
  const PROVIDER_ID = 'provider-123';

  const mockPluginConfig: Record<string, unknown> = { apiUrl: 'https://example.com' };

  const mockPluginCfg: IssueProviderPluginType = {
    id: PROVIDER_ID,
    isEnabled: true,
    issueProviderKey: PLUGIN_KEY,
    pluginId: 'test-plugin',
    pluginConfig: mockPluginConfig,
  } as IssueProviderPluginType;

  const mockHttpHelper: PluginHttp = {
    get: jasmine.createSpy('get'),
    post: jasmine.createSpy('post'),
    put: jasmine.createSpy('put'),
    patch: jasmine.createSpy('patch'),
    delete: jasmine.createSpy('delete'),
    request: jasmine.createSpy('request'),
  };

  const createMockDefinition = (
    overrides: Partial<IssueProviderPluginDefinition> = {},
  ): IssueProviderPluginDefinition => ({
    configFields: [],
    getHeaders: jasmine.createSpy('getHeaders').and.returnValue({}),
    searchIssues: jasmine
      .createSpy('searchIssues')
      .and.resolveTo([] as PluginSearchResult[]),
    getById: jasmine.createSpy('getById').and.resolveTo({
      id: '1',
      title: 'Test Issue',
    } as PluginIssue),
    getIssueLink: jasmine.createSpy('getIssueLink').and.returnValue('https://link'),
    issueDisplay: [],
    ...overrides,
  });

  const createMockProvider = (
    defOverrides: Partial<IssueProviderPluginDefinition> = {},
  ): RegisteredPluginIssueProvider => ({
    pluginId: 'test-plugin',
    registeredKey: PLUGIN_KEY,
    definition: createMockDefinition(defOverrides),
    name: 'Test Plugin',
    humanReadableName: 'Test Plugin',
    icon: 'bug_report',
    pollIntervalMs: 5000,
    issueStrings: { singular: 'Issue', plural: 'Issues' },
  });

  beforeEach(() => {
    registrySpy = jasmine.createSpyObj('PluginIssueProviderRegistryService', [
      'getProvider',
      'hasProvider',
      'getAvailableProviders',
    ]);
    pluginHttpSpy = jasmine.createSpyObj('PluginHttpService', ['createHttpHelper']);
    storeSpy = jasmine.createSpyObj('Store', ['select', 'pipe']);

    snackSpy = jasmine.createSpyObj('SnackService', ['open']);
    taskServiceSpy = jasmine.createSpyObj('TaskService', [
      'removeMultipleTasks',
      'getByIdOnce$',
    ]);
    tagServiceSpy = jasmine.createSpyObj('TagService', [
      'tagsNoMyDayAndNoList',
      'addTag',
    ]);
    isSyncEnabled = false;
    pluginHttpSpy.createHttpHelper.and.returnValue(mockHttpHelper);
    storeSpy.select.and.returnValue(of(mockPluginCfg));
    storeSpy.pipe.and.returnValue(of([]));
    registrySpy.hasProvider.and.returnValue(true);
    tagServiceSpy.tagsNoMyDayAndNoList.and.returnValue([]);
    tagServiceSpy.addTag.and.returnValue('new-tag-id');

    TestBed.configureTestingModule({
      providers: [
        PluginIssueProviderAdapterService,
        { provide: PluginIssueProviderRegistryService, useValue: registrySpy },
        { provide: PluginHttpService, useValue: pluginHttpSpy },
        { provide: Store, useValue: storeSpy },
        { provide: SnackService, useValue: snackSpy },
        { provide: TaskService, useValue: taskServiceSpy },
        { provide: TagService, useValue: tagServiceSpy },
        {
          provide: GlobalConfigService,
          useValue: { sync: () => ({ isEnabled: isSyncEnabled }) },
        },
      ],
    });

    service = TestBed.inject(PluginIssueProviderAdapterService);
  });

  describe('isEnabled', () => {
    it('should always return true', () => {
      expect(service.isEnabled()).toBe(true);
    });
  });

  describe('pollInterval', () => {
    it('should be 0', () => {
      expect(service.pollInterval).toBe(0);
    });
  });

  describe('testConnection', () => {
    it('should delegate to plugin definition testConnection', async () => {
      const testConnectionSpy = jasmine.createSpy('testConnection').and.resolveTo(true);
      const provider = createMockProvider({ testConnection: testConnectionSpy });
      registrySpy.getProvider.and.returnValue(provider);

      const result = await service.testConnection(
        mockPluginCfg as unknown as Parameters<typeof service.testConnection>[0],
      );

      expect(result).toBe(true);
      expect(testConnectionSpy).toHaveBeenCalledWith(mockPluginConfig, mockHttpHelper);
    });

    it('should return true when plugin definition has no testConnection', async () => {
      const provider = createMockProvider();
      delete (provider.definition as Partial<IssueProviderPluginDefinition>)
        .testConnection;
      registrySpy.getProvider.and.returnValue(provider);

      const result = await service.testConnection(
        mockPluginCfg as unknown as Parameters<typeof service.testConnection>[0],
      );

      expect(result).toBe(true);
    });

    it('should return false when plugin is not registered', async () => {
      registrySpy.getProvider.and.returnValue(undefined);

      const result = await service.testConnection(
        mockPluginCfg as unknown as Parameters<typeof service.testConnection>[0],
      );

      expect(result).toBe(false);
    });

    // Rethrows rather than collapsing to `false`: the dialog can only show a
    // reason if it gets one, and swallowing it left every plugin provider with a
    // bare "Connection failed" (#9635).
    it('should surface the reason when testConnection rejects', async () => {
      const testConnectionSpy = jasmine
        .createSpy('testConnection')
        .and.rejectWith(new Error('401 Unauthorized'));
      const provider = createMockProvider({ testConnection: testConnectionSpy });
      registrySpy.getProvider.and.returnValue(provider);
      spyOn(console, 'error');

      await expectAsync(
        service.testConnection(
          mockPluginCfg as unknown as Parameters<typeof service.testConnection>[0],
        ),
      ).toBeRejectedWithError('401 Unauthorized');
      expect(console.error).toHaveBeenCalled();
    });
  });

  describe('searchIssues', () => {
    it('should delegate to plugin definition and map results to SearchResultItem[]', async () => {
      const searchResults: PluginSearchResult[] = [
        { id: 'ISS-1', title: 'First Issue' },
        { id: 'ISS-2', title: 'Second Issue', status: 'open' },
      ];
      const provider = createMockProvider({
        searchIssues: jasmine.createSpy('searchIssues').and.resolveTo(searchResults),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const result = await service.searchIssues('test query', PROVIDER_ID);

      expect(result.length).toBe(2);
      expect(result[0]).toEqual({
        title: 'First Issue',
        issueType: PLUGIN_KEY,
        issueData: searchResults[0],
      });
      expect(result[1]).toEqual({
        title: 'Second Issue',
        issueType: PLUGIN_KEY,
        issueData: searchResults[1],
      });
      expect(provider.definition.searchIssues).toHaveBeenCalledWith(
        'test query',
        mockPluginConfig,
        mockHttpHelper,
      );
    });

    it('should return empty array when provider is not registered', async () => {
      registrySpy.getProvider.and.returnValue(undefined);

      const result = await service.searchIssues('test query', PROVIDER_ID);

      expect(result).toEqual([]);
    });

    it('should return empty array when cfg is not found in store', async () => {
      storeSpy.select.and.returnValue(throwError(() => new Error('Not found')));

      const result = await service.searchIssues('test query', PROVIDER_ID);

      expect(result).toEqual([]);
    });
  });

  describe('uploadAttachment', () => {
    it('hands the file to the plugin with the provider config', async () => {
      const uploadAttachment = jasmine.createSpy('uploadAttachment').and.resolveTo();
      registrySpy.getProvider.and.returnValue(createMockProvider({ uploadAttachment }));
      const file = new File(['x'], 'a.txt');

      await service.uploadAttachment(PROVIDER_ID, 'ISS-42', file);

      expect(uploadAttachment).toHaveBeenCalledWith(
        'ISS-42',
        file,
        mockPluginConfig,
        mockHttpHelper,
      );
    });

    it('rejects when the plugin cannot upload attachments', async () => {
      registrySpy.getProvider.and.returnValue(createMockProvider());

      await expectAsync(
        service.uploadAttachment(PROVIDER_ID, 'ISS-42', new File(['x'], 'a.txt')),
      ).toBeRejected();
    });
  });

  describe('getById', () => {
    it('should delegate to plugin definition getById', async () => {
      const issue: PluginIssue = {
        id: 'ISS-42',
        title: 'Found Issue',
        lastUpdated: 1000,
      };
      const provider = createMockProvider({
        getById: jasmine.createSpy('getById').and.resolveTo(issue),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const result = await service.getById('ISS-42', PROVIDER_ID);

      expect(result).toEqual(issue);
      expect(provider.definition.getById).toHaveBeenCalledWith(
        'ISS-42',
        mockPluginConfig,
        mockHttpHelper,
      );
    });

    it('should convert numeric id to string when calling getById', async () => {
      const issue: PluginIssue = { id: '123', title: 'Numeric Issue' };
      const provider = createMockProvider({
        getById: jasmine.createSpy('getById').and.resolveTo(issue),
      });
      registrySpy.getProvider.and.returnValue(provider);

      await service.getById(123, PROVIDER_ID);

      expect(provider.definition.getById).toHaveBeenCalledWith(
        '123',
        mockPluginConfig,
        mockHttpHelper,
      );
    });

    it('should return null when provider is not registered', async () => {
      registrySpy.getProvider.and.returnValue(undefined);

      const result = await service.getById('ISS-42', PROVIDER_ID);

      expect(result).toBeNull();
    });

    it('should return null when cfg is not found', async () => {
      storeSpy.select.and.returnValue(throwError(() => new Error('Not found')));

      const result = await service.getById('ISS-42', PROVIDER_ID);

      expect(result).toBeNull();
    });
  });

  describe('getAddTaskData', () => {
    it('should set related_to from parentId so the task nests under its parent', () => {
      const result = service.getAddTaskData({
        id: 'ISS-11',
        title: 'Child',
        parentId: 'ISS-10',
      } as PluginSearchResult);

      expect(result.related_to).toBe('ISS-10');
    });

    it('should not set related_to when parentId is absent', () => {
      const result = service.getAddTaskData({
        id: 'ISS-10',
        title: 'Parent',
      } as PluginSearchResult);

      expect('related_to' in result).toBe(false);
    });

    it('should synthesize IssueTask from IssueDataReduced', () => {
      const issueData = { id: 'ISS-10', title: 'New Feature' } as PluginSearchResult;

      const result = service.getAddTaskData(issueData);

      expect(result.title).toBe('New Feature');
      expect(result.issueId).toBe('ISS-10');
      expect(result.issueWasUpdated).toBe(false);
      expect(result.issueAttachmentNr).toBe(0);
      expect(result.issuePoints).toBeUndefined();
      expect(result.issueTimeTracked).toBeUndefined();
    });

    it('should set issueLastUpdated to 0 when lastUpdated is missing so first poll applies field mappings', () => {
      const result = service.getAddTaskData({
        id: 'X-1',
        title: 'Test',
      } as PluginSearchResult);

      expect(result.issueLastUpdated).toBe(0);
    });

    // GitLab weight; shown next to the task title in tag lists and focus mode
    it('takes issuePoints from a numeric points field', () => {
      const result = service.getAddTaskData({
        id: 'ISS-10',
        title: 'Weighted',
        points: 3,
      } as PluginSearchResult);

      expect(result.issuePoints).toBe(3);
    });

    it('takes timeEstimate from a positive timeEstimate field', () => {
      const result = service.getAddTaskData({
        id: 'ISS-10',
        title: 'Estimated',
        timeEstimate: 5400000,
      } as PluginSearchResult);

      expect(result.timeEstimate).toBe(5400000);
    });

    it('sets no timeEstimate for a zero or missing estimate', () => {
      for (const timeEstimate of [0, undefined, '1h']) {
        const result = service.getAddTaskData({
          id: 'ISS-10',
          title: 'Not estimated',
          timeEstimate,
        } as PluginSearchResult);

        expect(Object.keys(result)).not.toContain('timeEstimate');
      }
    });

    it('should derive dueDay from start timestamp when start is a number', () => {
      // 2026-03-19 12:00:00 UTC
      const issueData = {
        id: 'ISS-10',
        title: 'Event',
        start: 1774008000000,
      } as any;

      const result = service.getAddTaskData(issueData);

      expect((result as any).dueDay).toBeDefined();
      expect(typeof (result as any).dueDay).toBe('string');
      // Should be a YYYY-MM-DD string
      expect((result as any).dueDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('should not include dueDay when start is not a number', () => {
      const issueData = {
        id: 'ISS-10',
        title: 'Event',
        start: '2026-03-19',
      } as any;

      const result = service.getAddTaskData(issueData);

      expect((result as any).dueDay).toBeUndefined();
    });

    it('should not include dueDay when start is absent', () => {
      const issueData = { id: 'ISS-10', title: 'Event' } as any;

      const result = service.getAddTaskData(issueData);

      expect((result as any).dueDay).toBeUndefined();
    });

    it('should set dueWithTime when dueWithTime is a number (timed event)', () => {
      const ts = new Date('2026-03-19T14:00:00Z').getTime();
      const issueData = {
        id: 'ISS-10',
        title: 'Meeting',
        start: ts,
        dueWithTime: ts,
      } as any;

      const result = service.getAddTaskData(issueData);

      expect((result as any).dueWithTime).toBe(ts);
      expect((result as any).dueDay).toBeUndefined();
    });

    it('should set dueDay when start is present but dueWithTime is not (all-day event)', () => {
      const issueData = {
        id: 'ISS-10',
        title: 'All-day',
        start: new Date('2026-03-19').getTime(),
      } as any;

      const result = service.getAddTaskData(issueData);

      expect((result as any).dueDay).toBeDefined();
      expect((result as any).dueWithTime).toBeUndefined();
    });

    it('should apply tag mappings and seed sync values when cfg is available', () => {
      const issueData = {
        id: 'ISS-10',
        title: 'Tagged issue',
        labels: ['bug'],
        lastUpdated: 2000,
      } as PluginSearchResult;
      const provider = createMockProvider({
        fieldMappings: [
          {
            taskField: 'tagIds',
            issueField: 'labels',
            defaultDirection: 'both',
            toIssueValue: (v: unknown) => v,
            toTaskValue: (v: unknown) => v,
          },
        ],
        extractSyncValues: undefined,
      });
      registrySpy.getProvider.and.returnValue(provider);
      tagServiceSpy.tagsNoMyDayAndNoList.and.returnValue([
        { id: 'tag-bug', title: 'bug' } as any,
      ]);

      const result = service.getAddTaskDataForCfg(issueData, {
        ...mockPluginCfg,
        pluginConfig: {
          ...mockPluginConfig,
          twoWaySync: { tagIds: 'both' },
        },
      } as IssueProviderPluginType);

      expect(result.tagIds).toEqual(['tag-bug']);
      expect(result.issueLastSyncedValues).toEqual({ labels: ['bug'] });
      expect(result.issueLastUpdated).toBe(2000);
    });

    describe('doneStates', () => {
      const addTaskDataFor = (
        state: string,
        defOverrides: Partial<IssueProviderPluginDefinition> = {},
      ): IssueTask => {
        registrySpy.getProvider.and.returnValue(createMockProvider(defOverrides));
        return service.getAddTaskDataForCfg(
          { id: 'ISS-1', title: 'Issue', state } as PluginSearchResult,
          mockPluginCfg,
        );
      };

      it('should mark the task done when the state matches doneStates case-insensitively', () => {
        expect(addTaskDataFor('Shipped', { doneStates: ['shipped'] }).isDone).toBe(true);
      });

      it('should not fall back to the default done words when doneStates is set', () => {
        expect(addTaskDataFor('Resolved', { doneStates: ['Closed'] }).isDone).toBe(false);
      });

      it('should treat no state as done when doneStates is empty', () => {
        expect(addTaskDataFor('closed', { doneStates: [] }).isDone).toBe(false);
      });

      it('should use the default done words when doneStates is not set', () => {
        expect(addTaskDataFor('Resolved').isDone).toBe(true);
        expect(addTaskDataFor('closed').isDone).toBe(true);
        expect(addTaskDataFor('Shipped').isDone).toBe(false);
      });

      const refreshAfterImport = async (
        state: string,
        defOverrides: Partial<IssueProviderPluginDefinition>,
      ): Promise<{ imported: IssueTask; afterRefresh: Partial<Task> }> => {
        const imported = addTaskDataFor(state, defOverrides);
        registrySpy.getProvider.and.returnValue(
          createMockProvider({
            ...defOverrides,
            getById: jasmine.createSpy('getById').and.resolveTo({
              id: 'ISS-1',
              title: 'Issue (edited)',
              state,
              lastUpdated: 2000,
            } as PluginIssue),
          }),
        );
        const result = await service.getFreshDataForIssueTask({
          ...imported,
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
        } as unknown as Task);
        return { imported, afterRefresh: { ...imported, ...result!.taskChanges } };
      };

      it('should keep a task imported as done when the issue is refreshed', async () => {
        const { imported, afterRefresh } = await refreshAfterImport('Shipped', {
          doneStates: ['shipped'],
        });

        expect(imported.isDone).toBe(true);
        expect(afterRefresh.title).toBe('Issue (edited)');
        expect(afterRefresh.isDone).toBe(true);
      });

      it('should keep a task imported as open when the issue is refreshed and doneStates is empty', async () => {
        const { imported, afterRefresh } = await refreshAfterImport('Closed', {
          doneStates: [],
        });

        expect(imported.isDone).toBe(false);
        expect(afterRefresh.title).toBe('Issue (edited)');
        expect(afterRefresh.isDone).toBe(false);
      });
    });
  });

  describe('getFreshDataForIssueTask', () => {
    it('should return null when task has no issueProviderId', async () => {
      const task = { id: 'task-1', issueId: 'ISS-1' } as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    it('should return null when task has no issueId', async () => {
      const task = { id: 'task-1', issueProviderId: PROVIDER_ID } as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    // the finish-day worklog reads this marker; a remote edit must not reset it
    it('keeps the submitted-time marker when the issue is refreshed', async () => {
      const day = '2026-08-05';
      const provider = createMockProvider({
        getById: jasmine
          .createSpy('getById')
          .and.resolveTo({ id: 'ISS-5', title: 'Updated Issue', lastUpdated: 2000 }),
      });
      registrySpy.getProvider.and.returnValue(provider);
      const task = {
        id: 'task-1',
        issueId: 'ISS-5',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
        issueTimeTracked: { [day]: 3600000 },
      } as unknown as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result!.taskChanges.issueWasUpdated).toBe(true);
      expect(Object.keys(result!.taskChanges)).not.toContain('issueTimeTracked');
    });

    it('refreshes issuePoints from the issue', async () => {
      const provider = createMockProvider({
        getById: jasmine
          .createSpy('getById')
          .and.resolveTo({ id: 'ISS-5', title: 'Issue', lastUpdated: 2000, points: 5 }),
      });
      registrySpy.getProvider.and.returnValue(provider);
      const task = {
        id: 'task-1',
        issueId: 'ISS-5',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
        issuePoints: 2,
      } as unknown as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result!.taskChanges.issuePoints).toBe(5);
    });

    it('refreshes timeEstimate from the issue', async () => {
      const provider = createMockProvider({
        getById: jasmine.createSpy('getById').and.resolveTo({
          id: 'ISS-5',
          title: 'Issue',
          lastUpdated: 2000,
          timeEstimate: 7200000,
        }),
      });
      registrySpy.getProvider.and.returnValue(provider);
      const task = {
        id: 'task-1',
        issueId: 'ISS-5',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
        timeEstimate: 3600000,
      } as unknown as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result!.taskChanges.timeEstimate).toBe(7200000);
    });

    describe('with a timeEstimate field mapping', () => {
      const ESTIMATE_MAPPING: PluginFieldMapping = {
        taskField: 'timeEstimate',
        issueField: 'estimateHours',
        defaultDirection: 'pullOnly',
        toIssueValue: (v: unknown) => (v as number) / 3600000,
        toTaskValue: (v: unknown) => (v as number) * 3600000,
      };
      const issue = {
        id: 'ISS-5',
        title: 'Issue',
        lastUpdated: 2000,
        timeEstimate: 7200000,
        estimateHours: 3,
      } as PluginIssue;

      it('takes the estimate from the mapping on add', () => {
        registrySpy.getProvider.and.returnValue(
          createMockProvider({ fieldMappings: [ESTIMATE_MAPPING] }),
        );

        const result = service.getAddTaskDataForCfg(issue, mockPluginCfg);

        expect(result.timeEstimate).toBe(3 * 3600000);
      });

      it('lets the mapping alone decide on refresh', async () => {
        registrySpy.getProvider.and.returnValue(
          createMockProvider({
            getById: jasmine.createSpy('getById').and.resolveTo(issue),
            fieldMappings: [ESTIMATE_MAPPING],
          }),
        );
        storeSpy.select.and.returnValue(
          of({
            ...mockPluginCfg,
            pluginConfig: { ...mockPluginConfig, twoWaySync: { timeEstimate: 'off' } },
          } as IssueProviderPluginType),
        );
        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          timeEstimate: 3600000,
          issueLastSyncedValues: { estimateHours: 1 },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        // direction off: neither the mapping nor the base timeEstimate writes it
        expect(Object.keys(result!.taskChanges)).not.toContain('timeEstimate');
      });
    });

    it('keeps the task estimate when the issue has none', async () => {
      const provider = createMockProvider({
        getById: jasmine
          .createSpy('getById')
          .and.resolveTo({ id: 'ISS-5', title: 'Issue', lastUpdated: 2000 }),
      });
      registrySpy.getProvider.and.returnValue(provider);
      const task = {
        id: 'task-1',
        issueId: 'ISS-5',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
        timeEstimate: 3600000,
      } as unknown as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(Object.keys(result!.taskChanges)).not.toContain('timeEstimate');
    });

    it('should return fresh data with taskChanges when issue is updated', async () => {
      const freshIssue: PluginIssue = {
        id: 'ISS-5',
        title: 'Updated Issue',
        lastUpdated: 2000,
      };
      const provider = createMockProvider({
        getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const task = {
        id: 'task-1',
        issueId: 'ISS-5',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
      } as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).not.toBeNull();
      expect(result!.issue).toEqual(freshIssue);
      expect(result!.issueTitle).toBe('Updated Issue');
      expect(result!.taskChanges.issueWasUpdated).toBe(true);
      expect(result!.taskChanges.issueLastUpdated).toBe(2000);
      expect(result!.taskChanges.title).toBe('Updated Issue');
    });

    // an issue without `state` (e.g. Redmine) says nothing about done-ness,
    // so a refresh must not reopen a task the user completed
    for (const state of [undefined, '']) {
      it(`should not touch isDone when the issue state is ${JSON.stringify(state)}`, async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.resolveTo({ id: 'ISS-5', title: 'T', state, lastUpdated: 2000 }),
        });
        registrySpy.getProvider.and.returnValue(provider);
        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          isDone: true,
        } as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result!.taskChanges.isDone).toBeUndefined();
      });
    }

    // calendar providers report 'confirmed' and declare neither doneStates nor
    // an isDone mapping, so an edited event must not reopen a done task (#9905)
    for (const doneStates of [undefined, []]) {
      it(`should not touch isDone without a done concept (doneStates ${JSON.stringify(doneStates)})`, async () => {
        const provider = createMockProvider({
          doneStates,
          getById: jasmine.createSpy('getById').and.resolveTo({
            id: 'ISS-5',
            title: 'T',
            state: 'confirmed',
            lastUpdated: 2000,
          }),
        });
        registrySpy.getProvider.and.returnValue(provider);
        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          isDone: true,
        } as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result!.taskChanges.title).toBe('T');
        expect(result!.taskChanges.isDone).toBeUndefined();
      });
    }

    it('should return null when issue is not updated', async () => {
      const freshIssue: PluginIssue = {
        id: 'ISS-5',
        title: 'Same Issue',
        lastUpdated: 1000,
      };
      const provider = createMockProvider({
        getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const task = {
        id: 'task-1',
        issueId: 'ISS-5',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
      } as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    it('should return null when issue has no lastUpdated', async () => {
      const freshIssue: PluginIssue = {
        id: 'ISS-5',
        title: 'No Update Time',
      };
      const provider = createMockProvider({
        getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const task = {
        id: 'task-1',
        issueId: 'ISS-5',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
      } as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    it('should return null when getById returns null', async () => {
      const provider = createMockProvider({
        getById: jasmine.createSpy('getById').and.resolveTo(null),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const task = {
        id: 'task-1',
        issueId: 'ISS-5',
        issueProviderId: PROVIDER_ID,
      } as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    it('should return null when provider is not registered', async () => {
      registrySpy.getProvider.and.returnValue(undefined);

      const task = {
        id: 'task-1',
        issueId: 'ISS-5',
        issueProviderId: PROVIDER_ID,
      } as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    describe('pull-side field mapping', () => {
      const FIELD_MAPPINGS: PluginFieldMapping[] = [
        {
          taskField: 'dueWithTime',
          issueField: 'start_dateTime',
          defaultDirection: 'both',
          mutuallyExclusive: ['dueDay'],
          toIssueValue: (v: unknown) => v,
          toTaskValue: (v: unknown) => (v ? new Date(v as string).getTime() : undefined),
        },
        {
          taskField: 'dueDay',
          issueField: 'start_date',
          defaultDirection: 'both',
          mutuallyExclusive: ['dueWithTime'],
          toIssueValue: (v: unknown) => v,
          toTaskValue: (v: unknown) => v,
        },
        {
          taskField: 'title',
          issueField: 'summary',
          defaultDirection: 'both',
          toIssueValue: (v: unknown) => v,
          toTaskValue: (v: unknown) => v,
        },
      ];

      const createProviderWithMappings = (
        issue: PluginIssue,
        syncValues: Record<string, unknown>,
      ): RegisteredPluginIssueProvider =>
        createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(issue),
          fieldMappings: FIELD_MAPPINGS,
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue(syncValues),
        });

      it('should pull changed field when direction is both', async () => {
        const freshIssue: PluginIssue = {
          id: 'ISS-1',
          title: 'Meeting',
          lastUpdated: 2000,
        };
        const syncValues = {
          summary: 'Meeting',
          // eslint-disable-next-line @typescript-eslint/naming-convention
          start_dateTime: '2026-03-20T10:00:00.000Z',
        };
        const provider = createProviderWithMappings(freshIssue, syncValues);
        registrySpy.getProvider.and.returnValue(provider);

        const cfgWithSync = {
          ...mockPluginCfg,
          pluginConfig: {
            ...mockPluginConfig,
            twoWaySync: { dueWithTime: 'both', title: 'both' },
          },
        } as IssueProviderPluginType;
        storeSpy.select.and.returnValue(of(cfgWithSync));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          issueLastSyncedValues: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            start_dateTime: '2026-03-19T10:00:00.000Z',
            summary: 'Meeting',
          },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['dueWithTime' as keyof Task]).toBe(
          new Date('2026-03-20T10:00:00.000Z').getTime(),
        );
      });

      it('should pull changed field when direction is pullOnly', async () => {
        const freshIssue: PluginIssue = {
          id: 'ISS-1',
          title: 'Updated',
          lastUpdated: 2000,
        };
        const syncValues = { summary: 'Updated' };
        const provider = createProviderWithMappings(freshIssue, syncValues);
        registrySpy.getProvider.and.returnValue(provider);

        const cfgWithSync = {
          ...mockPluginCfg,
          pluginConfig: {
            ...mockPluginConfig,
            twoWaySync: { title: 'pullOnly' },
          },
        } as IssueProviderPluginType;
        storeSpy.select.and.returnValue(of(cfgWithSync));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          issueLastSyncedValues: { summary: 'Original' },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['title' as keyof Task]).toBe('Updated');
      });

      it('should skip field when direction is pushOnly', async () => {
        const freshIssue: PluginIssue = {
          id: 'ISS-1',
          title: 'Unchanged',
          lastUpdated: 2000,
        };
        // eslint-disable-next-line @typescript-eslint/naming-convention
        const syncValues = { start_dateTime: '2026-03-20T10:00:00.000Z' };
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: FIELD_MAPPINGS,
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue(syncValues),
        });
        registrySpy.getProvider.and.returnValue(provider);

        const cfgWithSync = {
          ...mockPluginCfg,
          pluginConfig: {
            ...mockPluginConfig,
            twoWaySync: { dueWithTime: 'pushOnly' },
          },
        } as IssueProviderPluginType;
        storeSpy.select.and.returnValue(of(cfgWithSync));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          issueLastSyncedValues: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            start_dateTime: '2026-03-19T10:00:00.000Z',
          },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['dueWithTime' as keyof Task]).toBeUndefined();
      });

      it('should skip field when direction is off', async () => {
        const freshIssue: PluginIssue = {
          id: 'ISS-1',
          title: 'Unchanged',
          lastUpdated: 2000,
        };
        // eslint-disable-next-line @typescript-eslint/naming-convention
        const syncValues = { start_dateTime: '2026-03-20T10:00:00.000Z' };
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: FIELD_MAPPINGS,
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue(syncValues),
        });
        registrySpy.getProvider.and.returnValue(provider);

        const cfgWithSync = {
          ...mockPluginCfg,
          pluginConfig: {
            ...mockPluginConfig,
            twoWaySync: { dueWithTime: 'off' },
          },
        } as IssueProviderPluginType;
        storeSpy.select.and.returnValue(of(cfgWithSync));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          issueLastSyncedValues: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            start_dateTime: '2026-03-19T10:00:00.000Z',
          },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['dueWithTime' as keyof Task]).toBeUndefined();
      });

      it('keeps local title when the imported display title and fresh raw title map identically', async () => {
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo({
            id: '42',
            title: 'Original',
            lastUpdated: 2000,
          }),
          fieldMappings: [
            {
              taskField: 'title',
              issueField: 'title',
              defaultDirection: 'pullOnly',
              toIssueValue: (value: unknown) => value,
              toTaskValue: (value: unknown) =>
                String(value).startsWith('#42 ') ? value : `#42 ${value}`,
            },
          ],
        });
        registrySpy.getProvider.and.returnValue(provider);
        const task = {
          id: 'task-1',
          issueId: '42',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 0,
          title: 'Local plan',
          issueLastSyncedValues: { title: '#42 Original' },
        } as unknown as Task;
        const result = await service.getFreshDataForIssueTask(task);
        expect(result?.taskChanges.title).toBeUndefined();
        expect(result?.taskChanges.issueLastSyncedValues).toEqual({ title: 'Original' });
      });

      // Regression: github-issue-provider ships notes <- body with
      // defaultDirection 'off'. The refresh path applied every mapping regardless
      // of direction, so the next poll after any remote activity replaced whatever
      // the user had written in the task's notes with the issue body.
      it('should not pull a field whose defaultDirection is off over local content', async () => {
        const freshIssue = {
          id: 'ISS-1',
          title: 'Unchanged',
          lastUpdated: 2000,
          body: 'Remote description',
        } as unknown as PluginIssue;
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: [
            {
              taskField: 'notes',
              issueField: 'body',
              defaultDirection: 'off',
              toIssueValue: (v: unknown) => v,
              toTaskValue: (v: unknown) => v,
            },
          ] as PluginFieldMapping[],
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue({ body: 'Remote description' }),
        });
        registrySpy.getProvider.and.returnValue(provider);
        storeSpy.select.and.returnValue(of(mockPluginCfg));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          notes: 'My own notes',
          issueLastSyncedValues: {},
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['notes' as keyof Task]).toBeUndefined();
      });

      // Regression: gating the mappings was not enough. _buildBaseIssueTask
      // emits title/isDone straight from the raw issue, and the refresh path
      // spread it under the gated changes — so `off` still overwrote the local
      // title, and with the RAW value, losing what toTaskValue would have added
      // (github-issue-provider prefixes `#<number> `).
      it('should not overwrite a local title when the title direction is off', async () => {
        const freshIssue = {
          id: 'ISS-1',
          title: 'Raw remote title',
          lastUpdated: 2000,
        } as unknown as PluginIssue;
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: [
            {
              taskField: 'title',
              issueField: 'title',
              defaultDirection: 'pullOnly',
              toIssueValue: (v: unknown) => v,
              toTaskValue: (v: unknown) => `#1 ${v as string}`,
            },
          ] as PluginFieldMapping[],
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue({ title: 'Raw remote title' }),
        });
        registrySpy.getProvider.and.returnValue(provider);
        storeSpy.select.and.returnValue(
          of({
            ...mockPluginCfg,
            pluginConfig: { ...mockPluginConfig, twoWaySync: { title: 'off' } },
          } as IssueProviderPluginType),
        );

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          title: 'My own title',
          issueLastSyncedValues: {},
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['title' as keyof Task]).toBeUndefined();
      });

      // the poll after a push from a baseline-less task: the pushed field must
      // not flip back, and every other mapped field gets pulled and seeded
      it('should seed the full baseline after a push without reverting it', async () => {
        const freshIssue = {
          id: 'ISS-1',
          title: 'T',
          state: 'done',
          body: 'Remote',
          lastUpdated: 2000,
        } as unknown as PluginIssue;
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: [
            {
              taskField: 'isDone',
              issueField: 'state',
              defaultDirection: 'both',
              toIssueValue: (v: unknown) => (v ? 'done' : 'open'),
              toTaskValue: (v: unknown) => v === 'done',
            },
            {
              taskField: 'notes',
              issueField: 'body',
              defaultDirection: 'pullOnly',
              toIssueValue: (v: unknown) => v,
              toTaskValue: (v: unknown) => v,
            },
          ] as PluginFieldMapping[],
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue({ state: 'done', body: 'Remote' }),
        });
        registrySpy.getProvider.and.returnValue(provider);
        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          isDone: true,
          notes: 'Local',
          issueLastSyncedValues: { state: 'done' },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result!.taskChanges.isDone).toBeUndefined();
        expect(result!.taskChanges.notes).toBe('Remote');
        expect(result!.taskChanges.issueLastSyncedValues).toEqual({
          state: 'done',
          body: 'Remote',
        });
      });

      it('should not overwrite isDone when the status direction is off', async () => {
        const freshIssue = {
          id: 'ISS-1',
          title: 'Unchanged',
          state: 'closed',
          lastUpdated: 2000,
        } as unknown as PluginIssue;
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: [
            {
              taskField: 'isDone',
              issueField: 'state',
              defaultDirection: 'pullOnly',
              toIssueValue: (v: unknown) => v,
              toTaskValue: (v: unknown) => v === 'closed',
            },
          ] as PluginFieldMapping[],
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue({ state: 'closed' }),
        });
        registrySpy.getProvider.and.returnValue(provider);
        storeSpy.select.and.returnValue(
          of({
            ...mockPluginCfg,
            pluginConfig: { ...mockPluginConfig, twoWaySync: { isDone: 'off' } },
          } as IssueProviderPluginType),
        );

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          isDone: false,
          issueLastSyncedValues: {},
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['isDone' as keyof Task]).toBeUndefined();
      });

      // _buildBaseIssueTask turns a numeric `start` into a dueDay with no
      // mapping and no direction behind it, so a refresh must not reschedule
      // a task the user has already planned.
      it('should not set a due date from the raw issue on refresh', async () => {
        const freshIssue = {
          id: 'ISS-1',
          title: 'Unchanged',
          start: new Date('2026-03-20T10:00:00.000Z').getTime(),
          lastUpdated: 2000,
        } as unknown as PluginIssue;
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: [] as PluginFieldMapping[],
          extractSyncValues: jasmine.createSpy('extractSyncValues').and.returnValue({}),
        });
        registrySpy.getProvider.and.returnValue(provider);
        storeSpy.select.and.returnValue(of(mockPluginCfg));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          issueLastSyncedValues: {},
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['dueDay' as keyof Task]).toBeUndefined();
        expect(result!.taskChanges['dueWithTime' as keyof Task]).toBeUndefined();
      });

      // The direction is `both` here, so this is the local-edit guard rather
      // than the direction one: the remote did not touch the field, so whatever
      // the user changed locally must survive the refresh. Note the single
      // `returnValue` — an earlier `returnValues({}, syncValues)` fed the first
      // caller an empty object and hid a second, ungated pass over the mappings.
      it('should skip pull when fresh value equals last synced value', async () => {
        const freshIssue: PluginIssue = {
          id: 'ISS-1',
          title: 'Unchanged',
          lastUpdated: 2000,
        };
        // eslint-disable-next-line @typescript-eslint/naming-convention
        const syncValues = { start_dateTime: '2026-03-20T10:00:00.000Z' };
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: FIELD_MAPPINGS,
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue(syncValues),
        });
        registrySpy.getProvider.and.returnValue(provider);

        const cfgWithSync = {
          ...mockPluginCfg,
          pluginConfig: {
            ...mockPluginConfig,
            twoWaySync: { dueWithTime: 'both' },
          },
        } as IssueProviderPluginType;
        storeSpy.select.and.returnValue(of(cfgWithSync));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          issueLastSyncedValues: {
            // Same value as fresh -> no change detected
            // eslint-disable-next-line @typescript-eslint/naming-convention
            start_dateTime: '2026-03-20T10:00:00.000Z',
          },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['dueWithTime' as keyof Task]).toBeUndefined();
      });

      it('should use issue field fallback for tagIds when extractSyncValues is absent', async () => {
        const freshIssue: PluginIssue = {
          id: 'ISS-1',
          title: 'Tagged',
          lastUpdated: 2000,
          labels: ['bug'],
        };
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: [
            {
              taskField: 'tagIds',
              issueField: 'labels',
              defaultDirection: 'both',
              toIssueValue: (v: unknown) => v,
              toTaskValue: (v: unknown) => v,
            },
          ],
          extractSyncValues: undefined,
        });
        registrySpy.getProvider.and.returnValue(provider);

        const cfgWithSync = {
          ...mockPluginCfg,
          pluginConfig: {
            ...mockPluginConfig,
            twoWaySync: { tagIds: 'both' },
          },
        } as IssueProviderPluginType;
        storeSpy.select.and.returnValue(of(cfgWithSync));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          tagIds: ['local-bug-tag'],
          issueLastSyncedValues: { labels: ['bug'] },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['tagIds' as keyof Task]).toBeUndefined();
        expect(result!.taskChanges.issueLastSyncedValues).toEqual({ labels: ['bug'] });
      });

      it('should use issue field fallback for tagIds when extractSyncValues omits labels', async () => {
        const freshIssue: PluginIssue = {
          id: 'ISS-1',
          title: 'Tagged',
          lastUpdated: 2000,
          labels: ['bug'],
        };
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: [
            {
              taskField: 'tagIds',
              issueField: 'labels',
              defaultDirection: 'both',
              toIssueValue: (v: unknown) => v,
              toTaskValue: (v: unknown) => v,
            },
          ],
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue({ title: 'Tagged' }),
        });
        registrySpy.getProvider.and.returnValue(provider);

        const cfgWithSync = {
          ...mockPluginCfg,
          pluginConfig: {
            ...mockPluginConfig,
            twoWaySync: { tagIds: 'both' },
          },
        } as IssueProviderPluginType;
        storeSpy.select.and.returnValue(of(cfgWithSync));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          tagIds: ['local-bug-tag'],
          issueLastSyncedValues: { labels: ['bug'] },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['tagIds' as keyof Task]).toBeUndefined();
        expect(result!.taskChanges.issueLastSyncedValues).toEqual({ labels: ['bug'] });
      });

      it('should pass issueNumber from the fresh issue into ctx for toTaskValue', async () => {
        const freshIssue: PluginIssue = {
          id: 'ISS-1',
          title: 'Updated',
          lastUpdated: 2000,
          // GitHub-style extended field surfaced via ctx.issueNumber
          ...({ number: 42 } as Record<string, unknown>),
        } as PluginIssue;
        const syncValues = { summary: 'Updated' };
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
          fieldMappings: [
            {
              taskField: 'title',
              issueField: 'summary',
              defaultDirection: 'pullOnly',
              toIssueValue: (v: unknown) => v,
              toTaskValue: (v: unknown, ctx: { issueId: string; issueNumber?: number }) =>
                `#${ctx.issueNumber} ${v}`,
            },
          ],
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue(syncValues),
        });
        registrySpy.getProvider.and.returnValue(provider);

        const cfgWithSync = {
          ...mockPluginCfg,
          pluginConfig: {
            ...mockPluginConfig,
            twoWaySync: { title: 'pullOnly' },
          },
        } as IssueProviderPluginType;
        storeSpy.select.and.returnValue(of(cfgWithSync));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          issueLastSyncedValues: { summary: 'Original' },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges['title' as keyof Task]).toBe('#42 Updated');
      });

      it('should clear mutually exclusive fields when pulling dueWithTime', async () => {
        const freshIssue: PluginIssue = {
          id: 'ISS-1',
          title: 'Event',
          lastUpdated: 2000,
        };
        const syncValues = {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          start_dateTime: '2026-03-20T10:00:00.000Z',
          summary: 'Event',
        };
        const provider = createProviderWithMappings(freshIssue, syncValues);
        registrySpy.getProvider.and.returnValue(provider);

        const cfgWithSync = {
          ...mockPluginCfg,
          pluginConfig: {
            ...mockPluginConfig,
            twoWaySync: { dueWithTime: 'both' },
          },
        } as IssueProviderPluginType;
        storeSpy.select.and.returnValue(of(cfgWithSync));

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          dueDay: '2026-03-19',
          issueLastSyncedValues: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            start_dateTime: '2026-03-19T10:00:00.000Z',
          },
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        // dueDay should be cleared because dueWithTime is mutually exclusive
        expect(result!.taskChanges['dueDay' as keyof Task]).toBeNull();
      });

      it('should include issueLastSyncedValues in taskChanges', async () => {
        const freshIssue: PluginIssue = {
          id: 'ISS-1',
          title: 'Event',
          lastUpdated: 2000,
        };
        const syncValues = {
          summary: 'Event',
          // eslint-disable-next-line @typescript-eslint/naming-convention
          start_dateTime: '2026-03-20T10:00:00.000Z',
        };
        const provider = createProviderWithMappings(freshIssue, syncValues);
        registrySpy.getProvider.and.returnValue(provider);

        const task = {
          id: 'task-1',
          issueId: 'ISS-1',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
        } as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(result!.taskChanges.issueLastSyncedValues).toEqual(syncValues);
      });
    });

    describe('remote deletion handling', () => {
      const mockCurrentTask = (task: Task | undefined): void => {
        taskServiceSpy.getByIdOnce$.and.returnValue(of(task as Task));
      };

      const runSnackAction = (): void => {
        const snackParams = snackSpy.open.calls.mostRecent().args[0];
        if (typeof snackParams === 'string' || !snackParams.actionFn) {
          throw new Error('Expected an actionable warning');
        }
        snackParams.actionFn();
      };

      it('should warn with the current task instead of the stale request snapshot', async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.rejectWith(new HttpErrorResponse({ status: 404 })),
        });
        registrySpy.getProvider.and.returnValue(provider);
        spyOn(console, 'log');

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          timeSpent: 0,
          title: 'Old title',
        } as unknown as Task;
        mockCurrentTask({
          ...task,
          timeSpent: 1000,
          title: 'Current title',
        });

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).toBeNull();
        expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
        expect(snackSpy.open).toHaveBeenCalledWith(
          jasmine.objectContaining({
            type: 'WARNING',
            translateParams: { taskTitle: 'Current title' },
          }),
        );

        runSnackAction();
        expect(taskServiceSpy.removeMultipleTasks).toHaveBeenCalledOnceWith(['task-1']);
      });

      for (const status of [404, 410]) {
        it(`should only warn, not delete, an untracked task when getById returns ${status}`, async () => {
          const provider = createMockProvider({
            getById: jasmine
              .createSpy('getById')
              .and.rejectWith(new HttpErrorResponse({ status })),
          });
          registrySpy.getProvider.and.returnValue(provider);

          const task = {
            id: 'task-1',
            issueId: 'ISS-5',
            issueProviderId: PROVIDER_ID,
            timeSpent: 0,
            title: 'Untracked task',
          } as unknown as Task;
          mockCurrentTask(task);

          const result = await service.getFreshDataForIssueTask(task);

          expect(result).toBeNull();
          expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
          expect(snackSpy.open).toHaveBeenCalledOnceWith(
            jasmine.objectContaining({
              type: 'WARNING',
              msg: T.F.ISSUE.S.ISSUE_NOT_FOUND,
              translateParams: { taskTitle: 'Untracked task' },
              actionStr: T.G.DELETE,
              config: { duration: 0 },
            }),
          );

          runSnackAction();
          expect(taskServiceSpy.removeMultipleTasks).toHaveBeenCalledOnceWith(['task-1']);
        });
      }

      // the native HTTP path and plugins that look an item up themselves
      it('should warn for a 404 error that is not an HttpErrorResponse', async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.rejectWith(Object.assign(new Error('gone'), { status: 404 })),
        });
        registrySpy.getProvider.and.returnValue(provider);
        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          timeSpent: 0,
          title: 'Untracked task',
        } as unknown as Task;
        mockCurrentTask(task);

        expect(await service.getFreshDataForIssueTask(task)).toBeNull();
        expect(snackSpy.open).toHaveBeenCalledOnceWith(
          jasmine.objectContaining({ msg: T.F.ISSUE.S.ISSUE_NOT_FOUND }),
        );
      });

      it('should warn only once per task across repeated polls', async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.rejectWith(new HttpErrorResponse({ status: 404 })),
        });
        registrySpy.getProvider.and.returnValue(provider);

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          timeSpent: 0,
        } as unknown as Task;
        mockCurrentTask(task);

        await service.getFreshDataForIssueTasks([task]);
        await service.getFreshDataForIssueTasks([task]);
        await service.getFreshDataForIssueTask(task);

        expect(snackSpy.open).toHaveBeenCalledTimes(1);
        expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
      });

      it('should warn again once the task links another issue', async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.rejectWith(new HttpErrorResponse({ status: 404 })),
        });
        registrySpy.getProvider.and.returnValue(provider);

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
        } as unknown as Task;
        const relinkedTask = { ...task, issueId: 'ISS-6' } as Task;
        mockCurrentTask(task);
        await service.getFreshDataForIssueTask(task);
        mockCurrentTask(relinkedTask);
        await service.getFreshDataForIssueTask(relinkedTask);

        expect(snackSpy.open).toHaveBeenCalledTimes(2);
      });

      it('should aggregate several missing issues of one poll into one warning without delete', async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.rejectWith(new HttpErrorResponse({ status: 404 })),
        });
        registrySpy.getProvider.and.returnValue(provider);

        const tasks = ['task-1', 'task-2', 'task-3'].map(
          (id, i) =>
            ({
              id,
              issueId: `ISS-${i}`,
              issueProviderId: PROVIDER_ID,
              timeSpent: 0,
            }) as unknown as Task,
        );
        // task-3 was deleted while the request was in flight
        taskServiceSpy.getByIdOnce$.and.callFake((id: string) =>
          of(tasks.find((t) => t.id === id && id !== 'task-3') as Task),
        );

        const result = await service.getFreshDataForIssueTasks(tasks);
        await service.getFreshDataForIssueTasks(tasks);

        expect(result).toEqual([]);
        expect(snackSpy.open).toHaveBeenCalledOnceWith({
          type: 'WARNING',
          msg: T.F.ISSUE.S.ISSUES_NOT_FOUND,
          translateParams: { nr: 2 },
        });
        expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
      });

      it('should not warn about an untracked task after it was relinked', async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.rejectWith(new HttpErrorResponse({ status: 404 })),
        });
        registrySpy.getProvider.and.returnValue(provider);
        spyOn(console, 'log');

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          timeSpent: 0,
        } as unknown as Task;
        const relinkedTasks = [
          { ...task, issueId: 'ISS-6' },
          { ...task, issueProviderId: 'replacement-provider' },
        ];
        for (const relinkedTask of relinkedTasks) {
          mockCurrentTask(relinkedTask);

          const result = await service.getFreshDataForIssueTask(task);

          expect(result).toBeNull();
          expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
          expect(snackSpy.open).not.toHaveBeenCalled();
        }
      });

      it('should not delete a retained task from an old warning after it was relinked', async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.rejectWith(new HttpErrorResponse({ status: 404 })),
        });
        registrySpy.getProvider.and.returnValue(provider);
        spyOn(console, 'log');

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          timeSpent: 3600000,
          title: 'Tracked Task',
        } as unknown as Task;
        mockCurrentTask(task);
        await service.getFreshDataForIssueTask(task);

        const snackParams = snackSpy.open.calls.mostRecent().args[0];
        if (typeof snackParams === 'string') {
          fail('Expected an actionable warning');
          return;
        }
        const relinkedTasks = [
          { ...task, issueId: 'ISS-6' },
          { ...task, issueProviderId: 'replacement-provider' },
        ];
        for (const relinkedTask of relinkedTasks) {
          mockCurrentTask(relinkedTask);

          snackParams.actionFn?.();

          expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
        }
      });

      it('should not delete task on non-404 errors', async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.rejectWith(new HttpErrorResponse({ status: 500 })),
        });
        registrySpy.getProvider.and.returnValue(provider);
        spyOn(console, 'error');

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
        } as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).toBeNull();
        expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
        // a background refresh stays quiet
        expect(snackSpy.open).not.toHaveBeenCalled();
      });

      it('reports a failed refresh the user asked for instead of "no update"', async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.rejectWith(new Error('Server unreachable')),
        });
        registrySpy.getProvider.and.returnValue(provider);
        spyOn(console, 'error');

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
        } as Task;

        await expectAsync(
          service.getFreshDataForIssueTask(task, true, true),
        ).toBeRejectedWith(jasmine.objectContaining({ message: 'Issue refresh failed' }));
        expect(snackSpy.open).toHaveBeenCalledOnceWith({
          type: 'ERROR',
          msg: T.F.ISSUE.S.ERR_GENERIC,
          translateParams: {
            issueProviderName: 'Test Plugin',
            errTxt: 'Server unreachable',
          },
        });
        expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
      });

      it('should auto-delete task when issue state matches deletedStates (no time tracked)', async () => {
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo({
            id: 'ISS-5',
            title: 'Cancelled Event',
            state: 'cancelled',
            lastUpdated: 2000,
          } as PluginIssue),
          deletedStates: ['cancelled'],
        });
        registrySpy.getProvider.and.returnValue(provider);

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          timeSpent: 0,
        } as unknown as Task;
        mockCurrentTask(task);

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).toBeNull();
        expect(taskServiceSpy.removeMultipleTasks).toHaveBeenCalledWith(['task-1']);
        expect(snackSpy.open).toHaveBeenCalledWith(
          jasmine.objectContaining({
            type: 'CUSTOM',
            ico: 'delete_forever',
          }),
        );
      });

      it('should retain and offer delete when deletedStates matches with time tracked', async () => {
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo({
            id: 'ISS-5',
            title: 'Cancelled Event',
            state: 'cancelled',
            lastUpdated: 2000,
          } as PluginIssue),
          deletedStates: ['cancelled'],
        });
        registrySpy.getProvider.and.returnValue(provider);

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          timeSpent: 3600000,
          title: 'Tracked Task',
        } as unknown as Task;
        mockCurrentTask(task);

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).toBeNull();
        expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
        expect(snackSpy.open).toHaveBeenCalledWith(
          jasmine.objectContaining({
            type: 'WARNING',
            actionStr: T.G.DELETE,
          }),
        );
      });

      it('should NOT treat state as deleted when deletedStates is not set on provider', async () => {
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo({
            id: 'ISS-5',
            title: 'Cancelled Event',
            state: 'cancelled',
            lastUpdated: 2000,
          } as PluginIssue),
        });
        registrySpy.getProvider.and.returnValue(provider);

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          issueLastUpdated: 1000,
          timeSpent: 0,
        } as unknown as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).not.toBeNull();
        expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
      });

      it('should match deletedStates case-insensitively and auto-delete (no time tracked)', async () => {
        const provider = createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo({
            id: 'ISS-5',
            title: 'Cancelled Event',
            state: 'CANCELLED',
            lastUpdated: 2000,
          } as PluginIssue),
          deletedStates: ['cancelled'],
        });
        registrySpy.getProvider.and.returnValue(provider);

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
          timeSpent: 0,
        } as unknown as Task;
        mockCurrentTask(task);

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).toBeNull();
        expect(taskServiceSpy.removeMultipleTasks).toHaveBeenCalledWith(['task-1']);
        expect(snackSpy.open).toHaveBeenCalledWith(
          jasmine.objectContaining({
            type: 'CUSTOM',
            ico: 'delete_forever',
          }),
        );
      });

      it('should not delete task on non-HttpErrorResponse errors', async () => {
        const provider = createMockProvider({
          getById: jasmine
            .createSpy('getById')
            .and.rejectWith(new Error('Network error')),
        });
        registrySpy.getProvider.and.returnValue(provider);
        spyOn(console, 'error');

        const task = {
          id: 'task-1',
          issueId: 'ISS-5',
          issueProviderId: PROVIDER_ID,
        } as Task;

        const result = await service.getFreshDataForIssueTask(task);

        expect(result).toBeNull();
        expect(taskServiceSpy.removeMultipleTasks).not.toHaveBeenCalled();
      });
    });
  });

  describe('getFreshDataForIssueTasks', () => {
    it('should aggregate results for multiple tasks', async () => {
      const freshIssue: PluginIssue = {
        id: 'ISS-1',
        title: 'Issue One',
        lastUpdated: 5000,
      };
      const provider = createMockProvider({
        getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const tasks = [
        { id: 'task-1', issueId: 'ISS-1', issueProviderId: PROVIDER_ID } as Task,
        { id: 'task-2', issueId: 'ISS-1', issueProviderId: PROVIDER_ID } as Task,
      ];

      const result = await service.getFreshDataForIssueTasks(tasks);

      expect(result.length).toBe(2);
      expect(result[0].task.id).toBe('task-1');
      expect(result[1].task.id).toBe('task-2');
    });

    it('should skip tasks that return null from getFreshDataForIssueTask', async () => {
      const freshIssue: PluginIssue = {
        id: 'ISS-1',
        title: 'Issue One',
        lastUpdated: 5000,
      };
      const provider = createMockProvider({
        getById: jasmine.createSpy('getById').and.resolveTo(freshIssue),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const tasks = [
        { id: 'task-1', issueId: 'ISS-1', issueProviderId: PROVIDER_ID } as Task,
        { id: 'task-2' } as Task, // no issueProviderId - will return null
      ];

      const result = await service.getFreshDataForIssueTasks(tasks);

      expect(result.length).toBe(1);
      expect(result[0].task.id).toBe('task-1');
    });

    it('should fetch all issues with one getByIds call when provided', async () => {
      const getById = jasmine.createSpy('getById');
      const getByIds = jasmine.createSpy('getByIds').and.resolveTo([
        { id: 'ISS-1', title: 'One', lastUpdated: 5000 },
        { id: 'ISS-2', title: 'Two', lastUpdated: 5000 },
      ] as PluginIssue[]);
      registrySpy.getProvider.and.returnValue(createMockProvider({ getById, getByIds }));

      const tasks = [
        { id: 'task-1', issueId: 'ISS-1', issueProviderId: PROVIDER_ID } as Task,
        { id: 'task-2', issueId: 'ISS-2', issueProviderId: PROVIDER_ID } as Task,
        { id: 'task-3', issueId: 'ISS-1', issueProviderId: PROVIDER_ID } as Task,
        { id: 'task-4', issueId: 'GONE', issueProviderId: PROVIDER_ID } as Task,
      ];

      const result = await service.getFreshDataForIssueTasks(tasks);

      expect(getByIds).toHaveBeenCalledOnceWith(
        ['ISS-1', 'ISS-2', 'GONE'],
        jasmine.anything(),
        jasmine.anything(),
      );
      expect(getById).not.toHaveBeenCalled();
      expect(result.map((r) => r.task.id)).toEqual(['task-1', 'task-2', 'task-3']);
      expect(result[1].taskChanges.title).toBe('Two');
    });

    it('should apply the provider doneStates to batch-fetched issues', async () => {
      const getByIds = jasmine.createSpy('getByIds').and.resolveTo([
        { id: 'ISS-1', title: 'One', state: 'Shipped', lastUpdated: 5000 },
        { id: 'ISS-2', title: 'Two', state: 'closed', lastUpdated: 5000 },
      ] as PluginIssue[]);
      registrySpy.getProvider.and.returnValue(
        createMockProvider({ getByIds, doneStates: ['shipped'] }),
      );

      const result = await service.getFreshDataForIssueTasks([
        { id: 'task-1', issueId: 'ISS-1', issueProviderId: PROVIDER_ID } as Task,
        { id: 'task-2', issueId: 'ISS-2', issueProviderId: PROVIDER_ID } as Task,
      ]);

      expect(result.map((r) => r.taskChanges.isDone)).toEqual([true, false]);
    });

    it('should not set isDone on batch-fetched issues without a done concept', async () => {
      const getByIds = jasmine.createSpy('getByIds').and.resolveTo([
        { id: 'ISS-1', title: 'One', state: 'confirmed', lastUpdated: 5000 },
        { id: 'ISS-2', title: 'Two', state: 'closed', lastUpdated: 5000 },
      ] as PluginIssue[]);
      registrySpy.getProvider.and.returnValue(createMockProvider({ getByIds }));

      const result = await service.getFreshDataForIssueTasks([
        { id: 'task-1', issueId: 'ISS-1', issueProviderId: PROVIDER_ID } as Task,
        { id: 'task-2', issueId: 'ISS-2', issueProviderId: PROVIDER_ID } as Task,
      ]);

      expect(result.map((r) => r.taskChanges.title)).toEqual(['One', 'Two']);
      expect(result.map((r) => r.taskChanges.isDone)).toEqual([undefined, undefined]);
    });

    it('should batch per provider and fall back to getById without getByIds', async () => {
      const issue = { id: 'ISS-1', title: 'One', lastUpdated: 5000 } as PluginIssue;
      const getByIds = jasmine.createSpy('getByIds').and.resolveTo([issue]);
      const getById = jasmine.createSpy('getById').and.resolveTo(issue);
      const batched = createMockProvider({ getByIds });
      const single = createMockProvider({ getById });
      registrySpy.getProvider.and.callFake((key: string) =>
        key === 'plugin:single' ? single : batched,
      );
      const otherCfg = {
        ...mockPluginCfg,
        id: 'other',
        issueProviderKey: 'plugin:single',
      };
      // the per-task fallback reads the config once more
      storeSpy.select.and.returnValues(of(mockPluginCfg), of(otherCfg), of(otherCfg));

      const result = await service.getFreshDataForIssueTasks([
        { id: 'task-1', issueId: 'ISS-1', issueProviderId: PROVIDER_ID } as Task,
        { id: 'task-2', issueId: 'ISS-1', issueProviderId: 'other' } as Task,
      ]);

      expect(getByIds).toHaveBeenCalledOnceWith(
        ['ISS-1'],
        jasmine.anything(),
        jasmine.anything(),
      );
      expect(getById).toHaveBeenCalledTimes(1);
      expect(result.map((r) => r.task.id)).toEqual(['task-1', 'task-2']);
    });

    it('should return nothing when getByIds fails', async () => {
      const getByIds = jasmine.createSpy('getByIds').and.rejectWith(new Error('down'));
      registrySpy.getProvider.and.returnValue(createMockProvider({ getByIds }));

      const result = await service.getFreshDataForIssueTasks([
        { id: 'task-1', issueId: 'ISS-1', issueProviderId: PROVIDER_ID } as Task,
      ]);

      expect(result).toEqual([]);
    });
  });

  describe('issueLink', () => {
    it('should delegate to getIssueLink on the definition', async () => {
      const provider = createMockProvider({
        getIssueLink: jasmine
          .createSpy('getIssueLink')
          .and.returnValue('https://tracker.example.com/ISS-7'),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const result = await service.issueLink('ISS-7', PROVIDER_ID);

      expect(result).toBe('https://tracker.example.com/ISS-7');
      expect(provider.definition.getIssueLink).toHaveBeenCalledWith(
        'ISS-7',
        mockPluginConfig,
      );
    });

    it('should convert numeric issueId to string', async () => {
      const provider = createMockProvider({
        getIssueLink: jasmine
          .createSpy('getIssueLink')
          .and.returnValue('https://tracker.example.com/42'),
      });
      registrySpy.getProvider.and.returnValue(provider);

      await service.issueLink(42, PROVIDER_ID);

      expect(provider.definition.getIssueLink).toHaveBeenCalledWith(
        '42',
        mockPluginConfig,
      );
    });

    it("reads the issue's url when the link needs more than id and config", async () => {
      const getById = jasmine
        .createSpy('getById')
        .and.resolveTo({ id: 'ISS-7', title: 'T', url: 'https://linear.app/x/ISS-7' });
      registrySpy.getProvider.and.returnValue(
        createMockProvider({
          getIssueLink: jasmine.createSpy('getIssueLink').and.returnValue(''),
          getById,
          issueDisplay: [{ field: 'title', label: 'T', type: 'link', linkField: 'url' }],
        }),
      );

      expect(await service.issueLink('ISS-7', PROVIDER_ID)).toBe(
        'https://linear.app/x/ISS-7',
      );
      expect(getById).toHaveBeenCalled();
    });

    it('makes no request for a provider whose issues show no link', async () => {
      const getById = jasmine.createSpy('getById');
      registrySpy.getProvider.and.returnValue(
        createMockProvider({
          getIssueLink: jasmine.createSpy('getIssueLink').and.returnValue(''),
          getById,
          issueDisplay: [{ field: 'summary', label: 'S', type: 'text' }],
        }),
      );

      expect(await service.issueLink('ISS-7', PROVIDER_ID)).toBe('');
      expect(getById).not.toHaveBeenCalled();
    });

    it('should return empty string when cfg is not found', async () => {
      storeSpy.select.and.returnValue(throwError(() => new Error('Not found')));

      const result = await service.issueLink('ISS-7', PROVIDER_ID);

      expect(result).toBe('');
    });

    it('should return empty string when provider is not registered', async () => {
      registrySpy.getProvider.and.returnValue(undefined);

      const result = await service.issueLink('ISS-7', PROVIDER_ID);

      expect(result).toBe('');
    });
  });

  describe('getNewIssuesToAddToBacklog', () => {
    it('should delegate to getNewIssuesForBacklog and filter existing ids', async () => {
      const backlogIssues: PluginSearchResult[] = [
        { id: 'ISS-1', title: 'New One' },
        { id: 'ISS-2', title: 'New Two' },
        { id: 'ISS-3', title: 'New Three' },
      ];
      const provider = createMockProvider({
        getNewIssuesForBacklog: jasmine
          .createSpy('getNewIssuesForBacklog')
          .and.resolveTo(backlogIssues),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const result = await service.getNewIssuesToAddToBacklog!(PROVIDER_ID, ['ISS-2']);

      expect(result.length).toBe(2);
      expect(result.map((r) => (r as PluginSearchResult).id)).toEqual(['ISS-1', 'ISS-3']);
    });

    it('should defer a child whose parent is new in the same batch', async () => {
      const backlogIssues: PluginSearchResult[] = [
        { id: 'ISS-1', title: 'New parent' },
        { id: 'ISS-2', title: 'Child of new parent', parentId: 'ISS-1' },
        { id: 'ISS-3', title: 'Child of existing parent', parentId: 'ISS-9' },
        { id: 'ISS-4', title: 'Child of parent not in SP', parentId: 'ISS-8' },
      ];
      const provider = createMockProvider({
        getNewIssuesForBacklog: jasmine
          .createSpy('getNewIssuesForBacklog')
          .and.resolveTo(backlogIssues),
      });
      registrySpy.getProvider.and.returnValue(provider);

      const result = await service.getNewIssuesToAddToBacklog!(PROVIDER_ID, ['ISS-9']);

      expect(result.map((r) => (r as PluginSearchResult).id)).toEqual([
        'ISS-1',
        'ISS-3',
        'ISS-4',
      ]);
    });

    it('should return empty array when getNewIssuesForBacklog is not defined', async () => {
      const provider = createMockProvider();
      registrySpy.getProvider.and.returnValue(provider);

      const result = await service.getNewIssuesToAddToBacklog!(PROVIDER_ID, []);

      expect(result).toEqual([]);
    });

    it('should return empty array when provider is not registered', async () => {
      registrySpy.getProvider.and.returnValue(undefined);

      const result = await service.getNewIssuesToAddToBacklog!(PROVIDER_ID, []);

      expect(result).toEqual([]);
    });

    it('should return empty array when cfg is not found', async () => {
      storeSpy.select.and.returnValue(throwError(() => new Error('Not found')));

      const result = await service.getNewIssuesToAddToBacklog!(PROVIDER_ID, []);

      expect(result).toEqual([]);
    });
  });

  describe('opaque lastUpdated (isLastUpdatedOpaque)', () => {
    const refresh = async (
      isLastUpdatedOpaque: boolean | undefined,
      lastUpdated: number,
      stored: number,
    ): Promise<unknown> => {
      registrySpy.getProvider.and.returnValue(
        createMockProvider({
          isLastUpdatedOpaque,
          getById: jasmine
            .createSpy('getById')
            .and.resolveTo({ id: 'ISS-5', title: 'Issue', lastUpdated }),
        }),
      );
      return service.getFreshDataForIssueTask({
        id: 'task-1',
        issueId: 'ISS-5',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: stored,
      } as unknown as Task);
    };

    it('treats any different marker as an update, also a smaller one', async () => {
      expect(await refresh(true, -5, 100)).not.toBeNull();
      expect(await refresh(true, 100, 100)).toBeNull();
    });

    it('keeps the greater-than rule for timestamps', async () => {
      expect(await refresh(undefined, -5, 100)).toBeNull();
      expect(await refresh(undefined, 200, 100)).not.toBeNull();
    });
  });

  describe('pull-only field mappings on add', () => {
    const dayMapping: PluginFieldMapping = {
      taskField: 'dueDay',
      issueField: 'dtstart',
      defaultDirection: 'pullOnly',
      isPullOnly: true,
      toIssueValue: () => undefined,
      toTaskValue: (v: unknown) => (typeof v === 'string' ? v : null),
    };

    it('clears the task field for a missing issue value (no default schedule)', () => {
      registrySpy.getProvider.and.returnValue(
        createMockProvider({ fieldMappings: [dayMapping] }),
      );
      const undated = service.getAddTaskDataForCfg(
        { id: 'a', title: 'A' } as PluginSearchResult,
        mockPluginCfg,
      );
      expect('dueDay' in undated).toBe(true);
      expect(undated.dueDay).toBeNull();
      const dated = service.getAddTaskDataForCfg(
        { id: 'a', title: 'A', dtstart: '2026-12-10' } as PluginSearchResult,
        mockPluginCfg,
      );
      expect(dated.dueDay).toBe('2026-12-10');
    });

    it('keeps skipping missing values for other mappings', () => {
      registrySpy.getProvider.and.returnValue(
        createMockProvider({ fieldMappings: [{ ...dayMapping, isPullOnly: undefined }] }),
      );
      const undated = service.getAddTaskDataForCfg(
        { id: 'a', title: 'A' } as PluginSearchResult,
        mockPluginCfg,
      );
      expect('dueDay' in undated).toBe(false);
    });
  });

  describe('pull-only date pairs on refresh', () => {
    const dateMapping = (taskField: 'dueDay' | 'dueWithTime'): PluginFieldMapping => ({
      taskField,
      issueField: 'dtstart',
      defaultDirection: 'pullOnly',
      isPullOnly: true,
      toIssueValue: () => undefined,
      toTaskValue:
        taskField === 'dueDay'
          ? (v: unknown) => (typeof v === 'string' ? v : null)
          : (v: unknown) => (typeof v === 'number' ? v : null),
    });

    const refresh = async (
      dtstart: unknown,
      lastDtstart: unknown,
      twoWaySync: Record<string, string> = {},
    ): Promise<Partial<Task>> => {
      const issue = { id: 'ISS-1', title: 'T', lastUpdated: 2000, dtstart };
      registrySpy.getProvider.and.returnValue(
        createMockProvider({
          getById: jasmine.createSpy('getById').and.resolveTo(issue),
          fieldMappings: [dateMapping('dueWithTime'), dateMapping('dueDay')],
          extractSyncValues: jasmine
            .createSpy('extractSyncValues')
            .and.returnValue({ dtstart }),
        }),
      );
      storeSpy.select.and.returnValue(
        of({
          ...mockPluginCfg,
          pluginConfig: { ...mockPluginConfig, twoWaySync },
        } as IssueProviderPluginType),
      );
      const result = await service.getFreshDataForIssueTask({
        id: 'task-1',
        issueId: 'ISS-1',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
        dueWithTime: 1234,
        issueLastSyncedValues: { dtstart: lastDtstart },
      } as unknown as Task);
      return result!.taskChanges;
    };

    it('clears a local time when the server moves an all-day date', async () => {
      const changes = await refresh('2026-12-11', '2026-12-10');
      expect(changes.dueDay).toBe('2026-12-11');
      expect(changes.dueWithTime).toBeNull();
    });

    it('clears the day when the server sets a time', async () => {
      const changes = await refresh(5000, '2026-12-10');
      expect(changes.dueWithTime).toBe(5000);
      expect(changes.dueDay).toBeNull();
    });

    it('leaves a local plan alone while the server date stays', async () => {
      const changes = await refresh('2026-12-10', '2026-12-10');
      expect('dueDay' in changes).toBe(false);
      expect('dueWithTime' in changes).toBe(false);
    });

    it('keeps a date that exists only in the app', async () => {
      const changes = await refresh(undefined, undefined);
      expect('dueDay' in changes).toBe(false);
      expect('dueWithTime' in changes).toBe(false);
    });

    it("follows the first mapping's direction for the whole pair", async () => {
      const off = await refresh('2026-12-11', '2026-12-10', {
        dueWithTime: 'off',
        dueDay: 'pullOnly',
      });
      expect('dueDay' in off).toBe(false);
      expect('dueWithTime' in off).toBe(false);
      const on = await refresh('2026-12-11', '2026-12-10', {
        dueWithTime: 'pullOnly',
        dueDay: 'off',
      });
      expect(on.dueDay).toBe('2026-12-11');
      expect(on.dueWithTime).toBeNull();
    });
  });

  describe('subtasks', () => {
    it('adds the parent issue as related_to', () => {
      registrySpy.getProvider.and.returnValue(createMockProvider());
      const data = service.getAddTaskDataForCfg(
        { id: 'child', title: 'Child', parentId: 'parent' } as PluginSearchResult,
        mockPluginCfg,
      );
      expect(data.related_to).toBe('parent');
      const self = service.getAddTaskDataForCfg(
        { id: 'child', title: 'Child', parentId: 'child' } as PluginSearchResult,
        mockPluginCfg,
      );
      expect(self.related_to).toBeUndefined();
    });

    it("returns the plugin's subtasks without the parent itself", async () => {
      const getSubTasks = jasmine.createSpy('getSubTasks').and.resolveTo([
        { id: 'c1', title: 'C1' },
        { id: 'p', title: 'Self' },
      ]);
      registrySpy.getProvider.and.returnValue(createMockProvider({ getSubTasks }));
      const result = await service.getSubTasks('p', PROVIDER_ID);
      expect(result.map((r) => (r as PluginSearchResult).id)).toEqual(['c1']);
      expect(getSubTasks).toHaveBeenCalledWith('p', mockPluginConfig, mockHttpHelper);
    });

    it('returns no subtasks for a plugin without getSubTasks', async () => {
      registrySpy.getProvider.and.returnValue(createMockProvider());
      expect(await service.getSubTasks('p', PROVIDER_ID)).toEqual([]);
    });
  });

  describe('backlog import of issues created for a task', () => {
    const setupBacklog = (
      taskEntities: Record<string, unknown>,
    ): jasmine.Spy<
      NonNullable<IssueProviderPluginDefinition['getNewIssuesForBacklog']>
    > => {
      const getNewIssuesForBacklog = jasmine
        .createSpy('getNewIssuesForBacklog')
        .and.resolveTo([
          { id: 'foreign', title: 'Foreign' },
          { id: 'mine', title: 'Mine', createdForTaskId: 'task-1' },
        ]);
      registrySpy.getProvider.and.returnValue(
        createMockProvider({ getNewIssuesForBacklog }),
      );
      storeSpy.select.and.callFake(((selector: unknown) =>
        selector === selectTaskEntities
          ? of(taskEntities)
          : of(mockPluginCfg)) as unknown as typeof storeSpy.select);
      return getNewIssuesForBacklog;
    };
    const ids = (r: unknown[]): string[] => r.map((i) => (i as PluginSearchResult).id);

    it('skips it while its task exists and passes the existing ids', async () => {
      const spy = setupBacklog({ ['task-1']: { id: 'task-1' } });
      const result = await service.getNewIssuesToAddToBacklog!(PROVIDER_ID, ['x']);
      expect(ids(result)).toEqual(['foreign']);
      expect(spy).toHaveBeenCalledWith(mockPluginConfig, mockHttpHelper, {
        existingIssueIds: ['x'],
      });
    });

    it('imports it when its task is gone and sync is off', async () => {
      setupBacklog({});
      expect(ids(await service.getNewIssuesToAddToBacklog!(PROVIDER_ID, []))).toEqual([
        'foreign',
        'mine',
      ]);
    });

    it('always skips it with sync on, since sync delivers the linked task', async () => {
      isSyncEnabled = true;
      setupBacklog({});
      expect(ids(await service.getNewIssuesToAddToBacklog!(PROVIDER_ID, []))).toEqual([
        'foreign',
      ]);
    });
  });

  describe('tagIds opt-in backfill (#12205)', () => {
    const createTagProvider = (
      issue: PluginIssue,
      defaultDirection: 'off' | 'pullOnly' | 'both' = 'off',
    ): RegisteredPluginIssueProvider =>
      createMockProvider({
        getById: jasmine.createSpy('getById').and.resolveTo(issue),
        fieldMappings: [
          {
            taskField: 'title',
            issueField: 'title',
            defaultDirection: 'pullOnly',
            toIssueValue: (v: unknown) => v,
            toTaskValue: (v: unknown) => v,
          },
          {
            taskField: 'tagIds',
            issueField: 'labels',
            defaultDirection,
            toIssueValue: (v: unknown) => v,
            toTaskValue: (v: unknown) => v,
          },
        ],
        extractSyncValues: undefined,
      });

    const cfgWithTagSync = (
      tagDir?: 'off' | 'pullOnly' | 'pushOnly' | 'both',
      isAutoCreateTags = true,
    ): IssueProviderPluginType =>
      ({
        ...mockPluginCfg,
        pluginConfig: {
          ...mockPluginConfig,
          isAutoCreateTags,
          twoWaySync: tagDir ? { tagIds: tagDir } : {},
        },
      }) as IssueProviderPluginType;

    it('does not seed labels baseline on import when tagIds direction is off', () => {
      const issue = {
        id: 'ISS-11',
        title: 'Issue without pulled tags',
        labels: ['bug'],
        lastUpdated: 1000,
      } as PluginSearchResult;
      registrySpy.getProvider.and.returnValue(createTagProvider(issue, 'off'));

      const result = service.getAddTaskDataForCfg(issue, cfgWithTagSync());

      expect(result.tagIds).toBeUndefined();
      expect(result.issueLastSyncedValues).toEqual({
        title: 'Issue without pulled tags',
      });
    });

    it('does not seed labels baseline on refresh while tagIds direction is off', async () => {
      const issue: PluginIssue = {
        id: 'ISS-11',
        title: 'Updated title',
        labels: ['bug'],
        lastUpdated: 2000,
      };
      registrySpy.getProvider.and.returnValue(createTagProvider(issue, 'off'));
      storeSpy.select.and.returnValue(of(cfgWithTagSync('off')));

      const task = {
        id: 'task-1',
        issueId: 'ISS-11',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
        tagIds: ['manual-tag'],
        issueLastSyncedValues: { title: 'Original title' },
      } as unknown as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).not.toBeNull();
      expect(result!.taskChanges.title).toBe('Updated title');
      expect(result!.taskChanges.tagIds).toBeUndefined();
      expect(result!.taskChanges.issueLastSyncedValues).toEqual({
        title: 'Updated title',
      });
    });

    it('backfills labels when switched to pullOnly even without an upstream lastUpdated bump', async () => {
      const issue: PluginIssue = {
        id: 'ISS-11',
        title: 'Unchanged title',
        labels: ['bug', 'frontend'],
        lastUpdated: 1000,
      };
      registrySpy.getProvider.and.returnValue(createTagProvider(issue, 'off'));
      storeSpy.select.and.returnValue(of(cfgWithTagSync('pullOnly', true)));
      tagServiceSpy.tagsNoMyDayAndNoList.and.returnValue([
        { id: 'tag-bug', title: 'bug' } as any,
      ]);
      tagServiceSpy.addTag.and.returnValue('tag-frontend');

      const task = {
        id: 'task-1',
        issueId: 'ISS-11',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
        tagIds: ['manual-tag'],
        issueLastSyncedValues: { title: 'Unchanged title' },
      } as unknown as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).not.toBeNull();
      expect(result!.taskChanges.issueWasUpdated).toBeUndefined();
      expect(result!.taskChanges.tagIds).toEqual([
        'manual-tag',
        'tag-bug',
        'tag-frontend',
      ]);
      expect(result!.taskChanges.issueLastSyncedValues).toEqual({
        title: 'Unchanged title',
        labels: ['bug', 'frontend'],
      });

      // Subsequent refresh with the baseline seeded is a no-op
      const second = await service.getFreshDataForIssueTask({
        ...task,
        ...result!.taskChanges,
      } as Task);
      expect(second).toBeNull();
    });

    it('preserves existing local tags when backfilling with empty or unmatched labels', async () => {
      const issueWithUnmatched: PluginIssue = {
        id: 'ISS-12',
        title: 'Issue',
        labels: ['unknown-label'],
        lastUpdated: 1000,
      };
      registrySpy.getProvider.and.returnValue(
        createTagProvider(issueWithUnmatched, 'off'),
      );
      storeSpy.select.and.returnValue(of(cfgWithTagSync('both', false)));
      tagServiceSpy.tagsNoMyDayAndNoList.and.returnValue([]);

      const task = {
        id: 'task-1',
        issueId: 'ISS-12',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
        tagIds: ['manual-tag'],
        issueLastSyncedValues: { title: 'Issue' },
      } as unknown as Task;

      const unmatchedResult = await service.getFreshDataForIssueTask(task);
      expect(unmatchedResult).not.toBeNull();
      expect(unmatchedResult!.taskChanges.tagIds).toBeUndefined();
      expect(unmatchedResult!.taskChanges.issueLastSyncedValues).toEqual({
        title: 'Issue',
        labels: ['unknown-label'],
      });

      const issueEmpty: PluginIssue = {
        id: 'ISS-13',
        title: 'Issue',
        labels: [],
        lastUpdated: 1000,
      };
      registrySpy.getProvider.and.returnValue(createTagProvider(issueEmpty, 'off'));

      const emptyResult = await service.getFreshDataForIssueTask({
        ...task,
        issueId: 'ISS-13',
      } as Task);
      expect(emptyResult).not.toBeNull();
      expect(emptyResult!.taskChanges.tagIds).toBeUndefined();
      expect(emptyResult!.taskChanges.issueLastSyncedValues).toEqual({
        title: 'Issue',
        labels: [],
      });
    });

    it('replaces tags when remote labels later change after the baseline is seeded', async () => {
      const issue: PluginIssue = {
        id: 'ISS-11',
        title: 'Issue',
        labels: ['feature'],
        lastUpdated: 2000,
      };
      registrySpy.getProvider.and.returnValue(createTagProvider(issue, 'off'));
      storeSpy.select.and.returnValue(of(cfgWithTagSync('pullOnly', true)));
      tagServiceSpy.tagsNoMyDayAndNoList.and.returnValue([
        { id: 'tag-feature', title: 'feature' } as any,
      ]);

      const task = {
        id: 'task-1',
        issueId: 'ISS-11',
        issueProviderId: PROVIDER_ID,
        issueLastUpdated: 1000,
        tagIds: ['manual-tag', 'tag-bug'],
        issueLastSyncedValues: { title: 'Issue', labels: ['bug'] },
      } as unknown as Task;

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).not.toBeNull();
      expect(result!.taskChanges.tagIds).toEqual(['tag-feature']);
      expect(result!.taskChanges.issueLastSyncedValues).toEqual({
        title: 'Issue',
        labels: ['feature'],
      });
    });
  });
});

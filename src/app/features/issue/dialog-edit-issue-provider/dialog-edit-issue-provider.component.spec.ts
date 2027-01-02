import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { T } from '../../../t.const';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { OAuthFlowConfig } from '@super-productivity/plugin-api';
import { firstValueFrom, of, Subject } from 'rxjs';
import { DialogEditIssueProviderComponent } from './dialog-edit-issue-provider.component';
import { ICAL_TYPE } from '../issue.const';
import { IssueProvider, IssueProviderKey } from '../issue.model';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { RegisteredPluginIssueProvider } from '../../../plugins/issue-provider/plugin-issue-provider.model';
import { PluginBridgeService } from '../../../plugins/plugin-bridge.service';
import { PluginService } from '../../../plugins/plugin.service';
import { TranslateService } from '@ngx-translate/core';
import { PluginHttpService } from '../../../plugins/issue-provider/plugin-http.service';
import { IssueService } from '../issue.service';
import { SnackService } from '../../../core/snack/snack.service';
import { TaskService } from '../../tasks/task.service';
import { TagService } from '../../tag/tag.service';
import { PluginOAuthBridgeService } from '../../../plugins/oauth/plugin-oauth-bridge.service';
import { PluginOAuthService } from '../../../plugins/oauth/plugin-oauth.service';
import {
  deleteOAuthTokens,
  loadOAuthTokens,
  saveOAuthTokens,
} from '../../../plugins/oauth/plugin-oauth-token-store';
import { GOOGLE_CALENDAR_PLUGIN_ID } from '../../../plugins/oauth/plugin-oauth-token-key.util';
import { CertTrustService } from '../cert-trust.service';
import { FormlyFieldConfig } from '@ngx-formly/core';

describe('DialogEditIssueProviderComponent', () => {
  let fixture: ComponentFixture<DialogEditIssueProviderComponent> | undefined;
  let component: DialogEditIssueProviderComponent;
  let beforeClosed$: Subject<void>;
  let pluginBridge: jasmine.SpyObj<PluginBridgeService>;
  let store: jasmine.SpyObj<Store>;
  let certTrust: jasmine.SpyObj<CertTrustService>;
  let cleanupPending: Promise<void> = Promise.resolve();

  const GOOGLE_PROVIDER_KEY = `plugin:${GOOGLE_CALENDAR_PLUGIN_ID}` as IssueProviderKey;
  const OTHER_PROVIDER_KEY = 'plugin:other-provider' as IssueProviderKey;
  const BASE_OAUTH_CONFIG: OAuthFlowConfig = {
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    clientId: 'desktop-client-id',
    webClientId: 'web-client-id',
    scopes: ['calendar.readonly'],
  };

  const tokenStoreKeys = [
    `${GOOGLE_CALENDAR_PLUGIN_ID}__oauth`,
    `${GOOGLE_CALENDAR_PLUGIN_ID}__oauth__new-provider`,
    `${GOOGLE_CALENDAR_PLUGIN_ID}__oauth__existing-provider`,
  ];

  const createProvider = (
    issueProviderKey: IssueProviderKey,
    pluginId: string,
  ): RegisteredPluginIssueProvider =>
    ({
      pluginId,
      registeredKey: issueProviderKey,
      definition: {
        configFields: [
          {
            key: 'connect',
            type: 'oauthButton',
            label: 'Connect',
            oauthConfig: BASE_OAUTH_CONFIG,
          },
        ],
        issueDisplay: [],
        getHeaders: () => ({}),
      },
      name: 'Plugin',
      humanReadableName: 'Plugin',
      icon: 'extension',
      pollIntervalMs: 0,
      issueStrings: { singular: 'Issue', plural: 'Issues' },
      useAgendaView: true,
    }) as unknown as RegisteredPluginIssueProvider;

  const createCaldavProvider = (): RegisteredPluginIssueProvider =>
    ({
      pluginId: 'caldav-issue-provider',
      registeredKey: 'CALDAV',
      definition: {
        configFields: [{ key: 'resourceName', type: 'input', label: 'Calendar' }],
        issueDisplay: [],
        getHeaders: () => ({}),
        updateIssue: () => Promise.resolve(),
        fieldMappings: [
          {
            taskField: 'title',
            issueField: 'summary',
            defaultDirection: 'both',
            toIssueValue: (v: unknown) => v,
            toTaskValue: (v: unknown) => v,
          },
          {
            taskField: 'dueDay',
            issueField: 'dtstart',
            defaultDirection: 'both',
            isPullOnly: true,
            toIssueValue: (v: unknown) => v,
            toTaskValue: (v: unknown) => v,
          },
          {
            taskField: 'deadlineDay',
            issueField: 'due',
            defaultDirection: 'pullOnly',
            isPullOnly: true,
            isDirectEditPush: true,
            toIssueValue: (v: unknown) => v,
            toTaskValue: (v: unknown) => v,
          },
        ],
      },
      name: 'CalDAV Todo',
      humanReadableName: 'CalDAV',
      icon: 'caldav',
      pollIntervalMs: 600000,
      issueStrings: { singular: 'Task', plural: 'Tasks' },
      useAgendaView: false,
      defaultAutoAddToBacklog: true,
    }) as unknown as RegisteredPluginIssueProvider;

  const createIssueProvider = (
    issueProviderKey: IssueProviderKey,
    pluginId: string,
    id = 'existing-provider',
  ): IssueProvider =>
    ({
      id,
      isEnabled: true,
      issueProviderKey,
      pluginId,
      pluginConfig: {},
    }) as IssueProvider;

  const createPluginBridgeSpy = (): jasmine.SpyObj<PluginBridgeService> => {
    const bridge = jasmine.createSpyObj<PluginBridgeService>('PluginBridgeService', [
      'restoreAndCheckOAuthTokens',
      'clearOAuthTokens',
      'clearOAuthToken',
      'startOAuthFlow',
    ]);
    bridge.restoreAndCheckOAuthTokens.and.resolveTo(false);
    bridge.clearOAuthTokens.and.resolveTo();
    bridge.clearOAuthToken.and.callFake((pluginId, tokenKey) => {
      const key = tokenKey ? `${pluginId}__oauth__${tokenKey}` : `${pluginId}__oauth`;
      cleanupPending = deleteOAuthTokens(key);
      return cleanupPending;
    });
    bridge.startOAuthFlow.and.callFake(async (pluginId, _config, tokenKey) => {
      const key = tokenKey ? `${pluginId}__oauth__${tokenKey}` : `${pluginId}__oauth`;
      tokenStoreKeys.push(key);
      await saveOAuthTokens(key, 'connected-credential');
      return {
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        expiresAt: 4102444800000,
      };
    });
    return bridge;
  };

  const setup = async ({
    data = { issueProviderKey: ICAL_TYPE },
    pluginProvider,
    bridge = createPluginBridgeSpy(),
  }: {
    data?: {
      issueProvider?: IssueProvider;
      issueProviderKey?: IssueProviderKey;
      isDuplicate?: boolean;
    };
    pluginProvider?: RegisteredPluginIssueProvider;
    bridge?: jasmine.SpyObj<PluginBridgeService> | Partial<PluginBridgeService>;
  } = {}): Promise<void> => {
    fixture?.destroy();
    TestBed.resetTestingModule();
    beforeClosed$ = new Subject<void>();
    pluginBridge = bridge as jasmine.SpyObj<PluginBridgeService>;
    store = jasmine.createSpyObj<Store>('Store', ['dispatch', 'select', 'pipe']);
    certTrust = jasmine.createSpyObj<CertTrustService>('CertTrustService', [
      'setPendingConfig',
    ]);
    certTrust.setPendingConfig.and.resolveTo();

    const pluginRegistry = jasmine.createSpyObj<PluginIssueProviderRegistryService>(
      'PluginIssueProviderRegistryService',
      [
        'hasProvider',
        'getUseAgendaView',
        'getProvider',
        'getName',
        'getConfigFields',
        'getFieldMappings',
      ],
    );
    pluginRegistry.hasProvider.and.callFake(
      (key: string) => !!pluginProvider && key === pluginProvider.registeredKey,
    );
    pluginRegistry.getUseAgendaView.and.returnValue(
      pluginProvider?.useAgendaView ?? false,
    );
    pluginRegistry.getProvider.and.callFake((key: string) =>
      pluginProvider && key === pluginProvider.registeredKey ? pluginProvider : undefined,
    );
    pluginRegistry.getName.and.returnValue(pluginProvider?.name ?? 'Plugin');
    pluginRegistry.getConfigFields.and.returnValue(
      pluginProvider?.definition.configFields ?? [],
    );
    pluginRegistry.getFieldMappings.and.returnValue(
      pluginProvider?.definition.fieldMappings ?? [],
    );

    await TestBed.configureTestingModule({
      imports: [DialogEditIssueProviderComponent],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: PluginIssueProviderRegistryService, useValue: pluginRegistry },
        { provide: PluginBridgeService, useValue: pluginBridge },
        {
          provide: PluginService,
          useValue: {
            pluginStates: () =>
              new Map([
                [
                  GOOGLE_CALENDAR_PLUGIN_ID,
                  {
                    manifest: {
                      id: GOOGLE_CALENDAR_PLUGIN_ID,
                      dataSharing: [{ recipient: 'Google Calendar', data: ['ids'] }],
                    },
                  },
                ],
              ]),
          },
        },
        { provide: TranslateService, useValue: { instant: (key: string) => key } },
        PluginOAuthBridgeService,
        PluginOAuthService,
        { provide: HttpClient, useValue: jasmine.createSpyObj('HttpClient', ['post']) },
        {
          provide: PluginHttpService,
          useValue: jasmine.createSpyObj('PluginHttpService', ['createHttpHelper']),
        },
        {
          provide: MatDialogRef,
          useValue: jasmine.createSpyObj('MatDialogRef', ['close', 'beforeClosed']),
        },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        { provide: Store, useValue: store },
        {
          provide: IssueService,
          useValue: jasmine.createSpyObj('IssueService', ['testConnection']),
        },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
        { provide: TaskService, useValue: { allTasks$: of([]) } },
        { provide: TagService, useValue: { tagsNoMyDayAndNoList$: of([]) } },
        { provide: CertTrustService, useValue: certTrust },
      ],
    })
      // Render nothing: we only exercise the component logic, not the
      // (heavy) template with its Material + child-component dependencies.
      .overrideComponent(DialogEditIssueProviderComponent, {
        set: { template: '', imports: [] },
      })
      .compileComponents();

    const dialogRef = TestBed.inject(MatDialogRef) as jasmine.SpyObj<
      MatDialogRef<DialogEditIssueProviderComponent>
    >;
    dialogRef.beforeClosed.and.returnValue(beforeClosed$.asObservable());

    fixture = TestBed.createComponent(DialogEditIssueProviderComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
    await Promise.resolve();
  };

  beforeEach(async () => {
    await setup();
  });

  afterEach(async () => {
    fixture?.destroy();
    await Promise.all(tokenStoreKeys.map((key) => deleteOAuthTokens(key)));
  });

  describe('auto import default for a new provider (#8275)', () => {
    it('is on for CalDAV, but inert until a default project is chosen', async () => {
      await setup({
        data: { issueProviderKey: 'CALDAV' },
        pluginProvider: createCaldavProvider(),
      });

      expect(component.model.isAutoAddToBacklog).toBe(true);
      expect(component.model.defaultProjectId).toBeNull();
    });

    it('stays off for other built-in providers', () => {
      expect(component.model.isAutoAddToBacklog).toBe(false);
    });
  });

  describe('new provider of a migrated key', () => {
    it('seeds the legacy fields released clients validate (OpenProject)', async () => {
      const key = 'OPEN_PROJECT' as IssueProviderKey;
      await setup({
        data: { issueProviderKey: key },
        pluginProvider: createProvider(key, 'open-project-issue-provider'),
      });
      expect(component.model as Record<string, unknown>).toEqual(
        jasmine.objectContaining({
          issueProviderKey: 'OPEN_PROJECT',
          pluginId: 'open-project-issue-provider',
          host: null,
          projectId: null,
          token: null,
          filterUsername: null,
          isShowTimeTrackingDialog: false,
          isShowTimeTrackingDialogForEachSubTask: false,
          isTransitionIssuesEnabled: false,
          isSetProgressOnTaskDone: false,
        }),
      );
    });

    it('seeds the legacy fields released clients validate (CalDAV)', async () => {
      await setup({
        data: { issueProviderKey: 'CALDAV' },
        pluginProvider: createCaldavProvider(),
      });
      expect(component.model as Record<string, unknown>).toEqual(
        jasmine.objectContaining({
          issueProviderKey: 'CALDAV',
          pluginId: 'caldav-issue-provider',
          caldavUrl: null,
          resourceName: null,
          username: null,
          password: null,
          categoryFilter: null,
        }),
      );
    });

    it('mirrors the CalDAV opt-ins into the legacy fields on save', async () => {
      await setup({
        data: {
          issueProvider: {
            id: 'cd1',
            isEnabled: true,
            issueProviderKey: 'CALDAV',
            pluginId: 'caldav-issue-provider',
            twoWaySync: { deleteOnServer: true, createOnServer: true },
            pluginConfig: { isDeleteOnServer: false, isAutoCreateIssues: false },
          } as unknown as IssueProvider,
        },
        pluginProvider: createCaldavProvider(),
      });
      component.submit(true);
      const action = store.dispatch.calls.mostRecent().args[0] as unknown as {
        issueProvider: { changes: Record<string, unknown> };
      };
      expect(action.issueProvider.changes['twoWaySync']).toEqual(
        jasmine.objectContaining({ deleteOnServer: false, createOnServer: false }),
      );
    });

    it('offers only pull directions for a pull-only field mapping', async () => {
      await setup({
        data: { issueProviderKey: 'CALDAV' },
        pluginProvider: createCaldavProvider(),
      });
      const pluginConfig = (component.model as Record<string, unknown>)[
        'pluginConfig'
      ] as Record<string, unknown>;
      // a push default of a pull-only mapping is normalized
      expect(pluginConfig['twoWaySync']).toEqual({
        title: 'both',
        dueDay: 'pullOnly',
        deadlineDay: 'pullOnly',
      });
      const twoWaySection = (component.fields as { fieldGroup?: unknown[] }[]).find(
        (f) =>
          (f as { props?: { label?: string } }).props?.label ===
          T.F.ISSUE.TWO_WAY_SYNC.SECTION,
      )!;
      const props = (
        key: string,
      ): { options: { value: string }[]; description?: string } =>
        (
          twoWaySection.fieldGroup as {
            key: string;
            props: { options: { value: string }[]; description?: string };
          }[]
        ).find((f) => f.key === key)!.props;
      const options = (key: string): string[] => props(key).options.map((o) => o.value);
      expect(options('pluginConfig.twoWaySync.title')).toEqual([
        'off',
        'pullOnly',
        'pushOnly',
        'both',
      ]);
      expect(options('pluginConfig.twoWaySync.dueDay')).toEqual(['off', 'pullOnly']);
      expect(props('pluginConfig.twoWaySync.dueDay').description).toBeUndefined();
      // Off by default, but the user can turn on pushing their own edits.
      expect(options('pluginConfig.twoWaySync.deadlineDay')).toEqual([
        'off',
        'pullOnly',
        'pushOnly',
        'both',
      ]);
      expect(props('pluginConfig.twoWaySync.deadlineDay').description).toBe(
        T.F.ISSUE.TWO_WAY_SYNC.DIRECT_EDIT_PUSH_DESCRIPTION,
      );
    });

    it('keeps a stored push direction of a field pushed for direct edits', async () => {
      await setup({
        data: {
          issueProvider: {
            id: 'cd1',
            isEnabled: true,
            issueProviderKey: 'CALDAV',
            pluginId: 'caldav-issue-provider',
            pluginConfig: { twoWaySync: { dueDay: 'both', deadlineDay: 'both' } },
          } as unknown as IssueProvider,
        },
        pluginProvider: createCaldavProvider(),
      });
      const pluginConfig = (component.model as Record<string, unknown>)[
        'pluginConfig'
      ] as Record<string, unknown>;
      expect(pluginConfig['twoWaySync']).toEqual({
        title: 'both',
        dueDay: 'pullOnly',
        deadlineDay: 'both',
      });
    });

    it('adds no legacy fields to other plugin providers', async () => {
      await setup({
        data: { issueProviderKey: OTHER_PROVIDER_KEY },
        pluginProvider: createProvider(OTHER_PROVIDER_KEY, 'other-provider'),
      });
      expect((component.model as Record<string, unknown>)['host']).toBeUndefined();
      expect(
        (component.model as Record<string, unknown>)['isTransitionIssuesEnabled'],
      ).toBeUndefined();
    });
  });

  describe('formlyModelChange (#8777 infinite rebuild-loop guard)', () => {
    // Formly runs in immutable mode (see formly-config.module.ts) and emits a
    // fresh clone of the full model on every change, short-circuiting its own
    // rebuild ONLY when it receives that exact reference back
    // (`_modelChangeValue === model`). If the handler runs the emitted model
    // through mergeIssueProviderModelUpdates() it produces a NEW object, defeats
    // that guard, and — because immutable mode re-clones array field values on
    // each rebuild — spins an infinite rebuild -> patchValue -> modelChange loop
    // that froze the whole app when picking a "Calendars to display" entry (an
    // array-valued multiSelect field). #8777
    it('assigns the emitted model by reference (no merged copy)', () => {
      const emitted = {
        ...component.model,
        pluginConfig: { readCalendarIds: ['primary'] },
      } as Partial<IssueProvider>;

      component.formlyModelChange(emitted);

      // Formly's immutable guard compares the top-level model reference; a merged
      // copy would differ and re-trigger a rebuild, looping forever on arrays.
      expect(component.model).toBe(emitted);
    });

    it('resets isConnectionWorks so a prior success is invalidated', () => {
      component.isConnectionWorks.set(true);

      component.formlyModelChange({ ...component.model } as Partial<IssueProvider>);

      expect(component.isConnectionWorks()).toBe(false);
    });
  });

  describe('customCfgCmpSave', () => {
    // Custom cfg components (Jira/Nextcloud-Deck) emit PARTIAL config
    // updates, so this path must still merge to preserve omitted keys.
    it('merges partial pluginConfig updates, preserving omitted keys', () => {
      component.model = {
        ...component.model,
        pluginConfig: { accountId: '1', bucketId: '10' },
      } as Partial<IssueProvider>;

      component.customCfgCmpSave({
        pluginConfig: { accountId: '2' },
      } as unknown as Parameters<typeof component.customCfgCmpSave>[0]);

      const model = component.model;
      const pluginConfig = 'pluginConfig' in model ? model.pluginConfig : undefined;
      expect(pluginConfig).toEqual({
        accountId: '2',
        bucketId: '10',
      });
    });
  });

  describe('data sharing disclosure', () => {
    it('shows the plugin declaration when connecting a new account', async () => {
      await setup({
        data: { issueProviderKey: GOOGLE_PROVIDER_KEY },
        pluginProvider: createProvider(GOOGLE_PROVIDER_KEY, GOOGLE_CALENDAR_PLUGIN_ID),
      });
      expect(component.dataSharingHtml).toContain('<strong>Google Calendar</strong>');
    });

    it('shows nothing when editing an existing connection', async () => {
      await setup({
        data: {
          issueProviderKey: GOOGLE_PROVIDER_KEY,
          issueProvider: createIssueProvider(
            GOOGLE_PROVIDER_KEY,
            GOOGLE_CALENDAR_PLUGIN_ID,
          ),
        },
        pluginProvider: createProvider(GOOGLE_PROVIDER_KEY, GOOGLE_CALENDAR_PLUGIN_ID),
      });
      expect(component.dataSharingHtml).toBe('');
    });
  });

  describe('Google OAuth dialog isolation', () => {
    it('with real OAuth persistence seeded only with legacy tokens, stays disconnected and creates no scoped copy', async () => {
      const legacyKey = `${GOOGLE_CALENDAR_PLUGIN_ID}__oauth`;
      await deleteOAuthTokens(legacyKey);
      await saveOAuthTokens(
        legacyKey,
        JSON.stringify({
          accessToken: 'legacy-access',
          refreshToken: 'legacy-refresh',
          tokenUrl: 'https://oauth2.googleapis.com/token',
          clientId: 'client-id',
          expiresAt: Date.now() + 3_600_000,
        }),
      );

      const bridge = {
        restoreAndCheckOAuthTokens: (
          pluginId: string,
          tokenKey?: string,
        ): Promise<boolean> =>
          TestBed.inject(PluginOAuthBridgeService).restoreAndCheckOAuthTokens(
            pluginId,
            BASE_OAUTH_CONFIG,
            tokenKey,
          ),
        clearOAuthToken: (pluginId: string, tokenKey?: string): Promise<void> =>
          TestBed.inject(PluginOAuthBridgeService).clearOAuthToken(pluginId, tokenKey),
        startOAuthFlow: (
          pluginId: string,
          oauthConfig: OAuthFlowConfig,
          tokenKey?: string,
        ) =>
          TestBed.inject(PluginOAuthBridgeService).startOAuthFlow(
            pluginId,
            oauthConfig,
            tokenKey,
          ),
      } satisfies Partial<PluginBridgeService>;

      await setup({
        data: { issueProviderKey: GOOGLE_PROVIDER_KEY },
        pluginProvider: createProvider(GOOGLE_PROVIDER_KEY, GOOGLE_CALENDAR_PLUGIN_ID),
        bridge,
      });
      const scopedKey = `${GOOGLE_CALENDAR_PLUGIN_ID}__oauth__${component.model.id}`;
      tokenStoreKeys.push(scopedKey);
      expect(component.isOAuthConnected()).toBeFalse();
      expect(await loadOAuthTokens(scopedKey)).toBeNull();
      expect(await loadOAuthTokens(legacyKey)).not.toBeNull();
    });

    it('cleans a scoped Google token when a new provider dialog closes after connect', async () => {
      await setup({
        data: { issueProviderKey: GOOGLE_PROVIDER_KEY },
        pluginProvider: createProvider(GOOGLE_PROVIDER_KEY, GOOGLE_CALENDAR_PLUGIN_ID),
      });

      await component.connectOAuth(BASE_OAUTH_CONFIG);
      beforeClosed$.next();
      await cleanupPending;
      expect(
        await loadOAuthTokens(
          `${GOOGLE_CALENDAR_PLUGIN_ID}__oauth__${component.model.id}`,
        ),
      ).toBeNull();
    });

    it('cleans a scoped Google token if OAuth finishes after the new provider dialog was cancelled', async () => {
      const oauthDone$ = new Subject<{
        accessToken: string;
        refreshToken: string;
        expiresAt: number;
      }>();
      pluginBridge.startOAuthFlow.and.returnValue(firstValueFrom(oauthDone$));
      await setup({
        data: { issueProviderKey: GOOGLE_PROVIDER_KEY },
        pluginProvider: createProvider(GOOGLE_PROVIDER_KEY, GOOGLE_CALENDAR_PLUGIN_ID),
        bridge: pluginBridge,
      });

      const connectPromise = component.connectOAuth(BASE_OAUTH_CONFIG);
      beforeClosed$.next();
      await cleanupPending;
      const key = `${GOOGLE_CALENDAR_PLUGIN_ID}__oauth__${component.model.id}`;
      tokenStoreKeys.push(key);
      await saveOAuthTokens(key, 'credential-arriving-after-cancel');

      oauthDone$.next({
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        expiresAt: Date.now() + 60_000,
      });
      await connectPromise;

      expect(await loadOAuthTokens(key)).toBeNull();
      expect(component.isOAuthConnected()).toBeFalse();
    });

    it('cleans a scoped Google token when a new provider component is destroyed without a close event', async () => {
      await setup({
        data: { issueProviderKey: GOOGLE_PROVIDER_KEY },
        pluginProvider: createProvider(GOOGLE_PROVIDER_KEY, GOOGLE_CALENDAR_PLUGIN_ID),
      });

      await component.connectOAuth(BASE_OAUTH_CONFIG);
      fixture!.destroy();
      await cleanupPending;
      expect(
        await loadOAuthTokens(
          `${GOOGLE_CALENDAR_PLUGIN_ID}__oauth__${component.model.id}`,
        ),
      ).toBeNull();
    });

    it('keeps a scoped Google token after a new provider is saved with submit(true)', async () => {
      await setup({
        data: { issueProviderKey: GOOGLE_PROVIDER_KEY },
        pluginProvider: createProvider(GOOGLE_PROVIDER_KEY, GOOGLE_CALENDAR_PLUGIN_ID),
      });

      await component.connectOAuth(BASE_OAUTH_CONFIG);
      component.submit(true);
      beforeClosed$.next();
      await cleanupPending;
      expect(
        await loadOAuthTokens(
          `${GOOGLE_CALENDAR_PLUGIN_ID}__oauth__${component.model.id}`,
        ),
      ).toBe('connected-credential');
    });

    it('keeps existing saved provider tokens when the edit dialog closes', async () => {
      const issueProvider = createIssueProvider(
        GOOGLE_PROVIDER_KEY,
        GOOGLE_CALENDAR_PLUGIN_ID,
      );
      await setup({
        data: { issueProvider },
        pluginProvider: createProvider(GOOGLE_PROVIDER_KEY, GOOGLE_CALENDAR_PLUGIN_ID),
      });

      await component.connectOAuth(BASE_OAUTH_CONFIG);
      beforeClosed$.next();
      await cleanupPending;
      expect(
        await loadOAuthTokens(
          `${GOOGLE_CALENDAR_PLUGIN_ID}__oauth__${component.model.id}`,
        ),
      ).toBe('connected-credential');
    });

    it('does not clean legacy OAuth tokens for unscoped non-Google plugins', async () => {
      await setup({
        data: { issueProviderKey: OTHER_PROVIDER_KEY },
        pluginProvider: createProvider(OTHER_PROVIDER_KEY, 'other-provider'),
      });

      await component.connectOAuth(BASE_OAUTH_CONFIG);
      beforeClosed$.next();
      await cleanupPending;
      expect(await loadOAuthTokens('other-provider__oauth')).toBe('connected-credential');
    });
  });

  describe('certificate trust for the config under test (#11097)', () => {
    it('trusts the unsaved config before sending the test request', async () => {
      const issueService = TestBed.inject(IssueService) as jasmine.SpyObj<IssueService>;
      let resolveTrust!: () => void;
      certTrust.setPendingConfig.and.returnValue(
        new Promise<void>((resolve) => (resolveTrust = resolve)),
      );
      issueService.testConnection.and.resolveTo(true);

      const done = component.testConnection();
      await Promise.resolve();

      expect(certTrust.setPendingConfig).toHaveBeenCalledWith(component, component.model);
      expect(issueService.testConnection).not.toHaveBeenCalled();
      resolveTrust();
      await done;
      expect(issueService.testConnection).toHaveBeenCalled();
    });

    it('stops trusting the config when the dialog closes', () => {
      beforeClosed$.next();

      expect(certTrust.setPendingConfig).toHaveBeenCalledWith(component, null);
    });
  });

  describe('a loaded select that allows a custom value', () => {
    type Option = { label: string; value: string };
    const WORK: Option = { label: 'Work', value: 'Work' };
    let loadOptions: jasmine.Spy<() => Promise<Option[]>>;

    const providerWithField = (
      allowCustomValue = true,
    ): RegisteredPluginIssueProvider => {
      const provider = createCaldavProvider();
      provider.definition.configFields = [
        {
          key: 'resourceName',
          type: 'select',
          label: 'Calendar',
          required: true,
          options: [],
          loadOptions: (): Promise<Option[]> => loadOptions(),
          allowCustomValue,
        },
      ];
      return provider;
    };

    const editProvider = async (allowCustomValue = true): Promise<void> => {
      await setup({
        data: {
          issueProvider: {
            ...createIssueProvider('CALDAV' as IssueProviderKey, 'caldav-issue-provider'),
            pluginConfig: { resourceName: 'Saved' },
          } as IssueProvider,
        },
        pluginProvider: providerWithField(allowCustomValue),
      });
      await settled();
    };

    const settled = async (): Promise<void> => {
      for (let i = 0; i < 20 && component.optionsLoadState() === 'loading'; i++) {
        await new Promise((resolve) => setTimeout(resolve));
      }
    };

    const resourceField = (): FormlyFieldConfig => {
      const find = (fields: FormlyFieldConfig[]): FormlyFieldConfig | undefined => {
        for (const f of fields) {
          const found =
            f.key === 'pluginConfig.resourceName'
              ? f
              : f.fieldGroup && find(f.fieldGroup);
          if (found) {
            return found;
          }
        }
        return undefined;
      };
      return find(component.fields as FormlyFieldConfig[])!;
    };

    const snack = (): jasmine.SpyObj<SnackService> =>
      TestBed.inject(SnackService) as jasmine.SpyObj<SnackService>;

    beforeEach(() => {
      loadOptions = jasmine.createSpy('loadOptions').and.resolveTo([WORK]);
    });

    it('keeps the saved value as an option when the list does not hold it', async () => {
      await editProvider();

      expect(loadOptions).toHaveBeenCalled();
      expect(resourceField().type).toBe('select');
      expect(resourceField().templateOptions!.options).toEqual([
        WORK,
        { label: 'Saved', value: 'Saved' },
      ]);
    });

    it('turns into a text input when loading fails, quietly when the user did not ask', async () => {
      loadOptions.and.rejectWith(new Error('offline'));
      await editProvider();

      expect(component.optionsLoadState()).toBe('failed');
      expect(resourceField().type).toBe('input');
      expect(resourceField().templateOptions!.disabled).toBeFalse();
      expect(snack().open).not.toHaveBeenCalled();

      await component.loadDynamicOptions();
      expect(snack().open).toHaveBeenCalled();

      loadOptions.and.resolveTo([WORK]);
      await component.loadDynamicOptions();
      expect(resourceField().type).toBe('select');
    });

    it('turns into a text input when the list is empty', async () => {
      await setup({
        data: { issueProviderKey: 'CALDAV' as IssueProviderKey },
        pluginProvider: providerWithField(),
      });
      loadOptions.and.resolveTo([]);

      await component.loadDynamicOptions();

      expect(component.optionsLoadState()).toBe('empty');
      expect(resourceField().type).toBe('input');
      expect(resourceField().templateOptions!.disabled).toBeFalse();
    });

    it('leaves a select without the flag a select', async () => {
      loadOptions.and.rejectWith(new Error('offline'));
      await editProvider(false);

      expect(resourceField().type).toBe('select');
    });
  });

  describe('testConnection failure reporting (#9635)', () => {
    const openedSnack = (): { msg: string; translateParams: { errorMsg: string } } =>
      (
        TestBed.inject(SnackService) as jasmine.SpyObj<SnackService>
      ).open.calls.mostRecent().args[0] as {
        msg: string;
        translateParams: { errorMsg: string };
      };

    it('shows the status code so the user need not open dev tools', async () => {
      const issueService = TestBed.inject(IssueService) as jasmine.SpyObj<IssueService>;
      issueService.testConnection.and.rejectWith(
        new HttpErrorResponse({
          status: 401,
          statusText: 'Unauthorized',
          url: 'https://cal.example.com/x/basic.ics',
        }),
      );

      await component.testConnection();

      expect(openedSnack().msg).toBe(T.F.ISSUE.S.CONNECTION_FAILED_WITH_ERROR);
      expect(openedSnack().translateParams.errorMsg).toContain('401');
      expect(component.isConnectionWorks()).toBe(false);
    });

    // iCal/CalDAV URLs routinely embed a secret token and are masked on export;
    // an error toast gets screenshotted into bug reports, so it must not leak one.
    it('masks the request URL Angular bakes into the error message', async () => {
      const issueService = TestBed.inject(IssueService) as jasmine.SpyObj<IssueService>;
      issueService.testConnection.and.rejectWith(
        new HttpErrorResponse({
          status: 0,
          statusText: 'Unknown Error',
          url: 'https://cal.example.com/private/SECRET-TOKEN/basic.ics',
        }),
      );

      await component.testConnection();

      expect(openedSnack().translateParams.errorMsg).not.toContain('SECRET-TOKEN');
    });
  });
});

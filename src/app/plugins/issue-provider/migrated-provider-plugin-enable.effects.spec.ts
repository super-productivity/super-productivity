import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { BehaviorSubject } from 'rxjs';
import { issueProvidersFeature } from '../../features/issue/store/issue-provider.reducer';
import { IssueProvider } from '../../features/issue/issue.model';
import { HydrationStateService } from '../../op-log/apply/hydration-state.service';
import { PluginService } from '../plugin.service';
import { PluginMetaPersistenceService } from '../plugin-meta-persistence.service';
import { MigratedProviderPluginEnableEffects } from './migrated-provider-plugin-enable.effects';

type DisabledPlugin = ReturnType<
  PluginService['getDisabledIssueProviderPlugins']
>[number];

describe('MigratedProviderPluginEnableEffects', () => {
  let store: MockStore;
  let pluginService: jasmine.SpyObj<PluginService>;
  let pluginMeta: jasmine.SpyObj<PluginMetaPersistenceService>;
  let isInSyncWindow: ReturnType<typeof signal<boolean>>;
  let isInSyncWindow$: BehaviorSubject<boolean>;
  let metadata: Record<string, boolean>;

  const openProjectPlugin: DisabledPlugin = {
    pluginId: 'open-project-issue-provider',
    name: 'OpenProject Work Packages',
    icon: 'open_project',
    issueProviderKey: 'OPEN_PROJECT',
    useAgendaView: false,
  };
  const provider = (id: string, issueProviderKey: string): IssueProvider =>
    ({ id, issueProviderKey, isEnabled: true }) as unknown as IssueProvider;

  const setProviders = (providers: IssueProvider[]): void => {
    store.overrideSelector(issueProvidersFeature.selectAll, providers);
    store.refreshState();
  };
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r));
    }
  };

  beforeEach(() => {
    metadata = {};
    isInSyncWindow = signal(false);
    isInSyncWindow$ = new BehaviorSubject(false);
    pluginService = jasmine.createSpyObj<PluginService>('PluginService', [
      'isInitialized',
      'getDisabledIssueProviderPlugins',
      'enableAndActivatePlugin',
    ]);
    pluginService.isInitialized.and.returnValue(true);
    pluginService.getDisabledIssueProviderPlugins.and.returnValue([openProjectPlugin]);
    pluginService.enableAndActivatePlugin.and.resolveTo(null);
    pluginMeta = jasmine.createSpyObj<PluginMetaPersistenceService>('PluginMeta', [
      'hasPluginMetadata',
      'isPluginEnabled',
    ]);
    pluginMeta.hasPluginMetadata.and.callFake(async (id) => id in metadata);
    pluginMeta.isPluginEnabled.and.callFake(async (id) => metadata[id] ?? false);

    TestBed.configureTestingModule({
      providers: [
        MigratedProviderPluginEnableEffects,
        provideMockStore(),
        { provide: PluginService, useValue: pluginService },
        { provide: PluginMetaPersistenceService, useValue: pluginMeta },
        {
          provide: HydrationStateService,
          useValue: { isInSyncWindow, isInSyncWindow$ },
        },
      ],
    });
    store = TestBed.inject(MockStore);
    store.overrideSelector(issueProvidersFeature.selectAll, []);
    TestBed.inject(
      MigratedProviderPluginEnableEffects,
    ).enablePluginForNewProviderKey$.subscribe();
  });

  afterEach(() => store.resetSelectors());

  it('enables the plugin when a provider of its key arrives at runtime', async () => {
    setProviders([provider('op1', 'OPEN_PROJECT')]);
    await settle();

    expect(pluginService.enableAndActivatePlugin).toHaveBeenCalledOnceWith(
      'open-project-issue-provider',
    );
  });

  it('enables the plugin after the sync window that brought the provider', async () => {
    isInSyncWindow.set(true);
    isInSyncWindow$.next(true);
    setProviders([provider('op1', 'OPEN_PROJECT')]);
    await settle();
    expect(pluginService.enableAndActivatePlugin).not.toHaveBeenCalled();

    isInSyncWindow.set(false);
    isInSyncWindow$.next(false);
    await settle();
    expect(pluginService.enableAndActivatePlugin).toHaveBeenCalledOnceWith(
      'open-project-issue-provider',
    );
  });

  it('enables the plugin when synced metadata says enabled but it is not running', async () => {
    metadata['open-project-issue-provider'] = true;
    setProviders([provider('op1', 'OPEN_PROJECT')]);
    await settle();

    expect(pluginService.enableAndActivatePlugin).toHaveBeenCalled();
  });

  it('keeps a plugin the user disabled disabled', async () => {
    metadata['open-project-issue-provider'] = false;
    setProviders([provider('op1', 'OPEN_PROJECT')]);
    await settle();

    expect(pluginService.enableAndActivatePlugin).not.toHaveBeenCalled();
  });

  it('waits for the plugin system to finish starting, then enables', async () => {
    pluginService.isInitialized.and.returnValue(false);
    setProviders([provider('op1', 'OPEN_PROJECT')]);
    await settle();
    expect(pluginService.enableAndActivatePlugin).not.toHaveBeenCalled();

    // startup enabled nothing for it: the provider is still served afterwards
    pluginService.isInitialized.and.returnValue(true);
    await new Promise((r) => setTimeout(r, 600));
    await settle();
    expect(pluginService.enableAndActivatePlugin).toHaveBeenCalledOnceWith(
      'open-project-issue-provider',
    );
  });

  it('leaves a plugin startup already enabled alone', async () => {
    pluginService.isInitialized.and.returnValue(false);
    setProviders([provider('op1', 'OPEN_PROJECT')]);
    await settle();

    pluginService.getDisabledIssueProviderPlugins.and.returnValue([]);
    pluginService.isInitialized.and.returnValue(true);
    await new Promise((r) => setTimeout(r, 600));
    await settle();
    expect(pluginService.enableAndActivatePlugin).not.toHaveBeenCalled();
  });

  it('ignores providers of other keys', async () => {
    setProviders([provider('j1', 'JIRA'), provider('p1', 'plugin:x')]);
    await settle();

    expect(pluginService.enableAndActivatePlugin).not.toHaveBeenCalled();
  });
});

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { BehaviorSubject, of } from 'rxjs';

import { SidePanelEntriesService } from './side-panel-entries.service';
import { LayoutService } from '../layout/layout.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { PluginBridgeService } from '../../plugins/plugin-bridge.service';
import { togglePluginPanel } from '../layout/store/layout.actions';
import {
  selectActivePluginId,
  selectIsShowPluginPanel,
} from '../layout/store/layout.reducer';
import { DEFAULT_GLOBAL_CONFIG } from '../../features/config/default-global-config.const';
import { AppFeaturesConfig } from '../../features/config/global-config.model';
import { PluginSidePanelBtnCfg } from '../../plugins/plugin-api.model';

describe('SidePanelEntriesService', () => {
  let dispatch: jasmine.Spy;
  let activePluginId$: BehaviorSubject<string | null>;
  let isShowPluginPanel$: BehaviorSubject<boolean>;

  const setup = (
    over: Partial<AppFeaturesConfig>,
    buttons: PluginSidePanelBtnCfg[] = [],
  ): SidePanelEntriesService => {
    dispatch = jasmine.createSpy('dispatch');
    activePluginId$ = new BehaviorSubject<string | null>(null);
    isShowPluginPanel$ = new BehaviorSubject(false);
    const select = (selector: unknown): unknown =>
      selector === selectActivePluginId
        ? activePluginId$
        : selector === selectIsShowPluginPanel
          ? isShowPluginPanel$
          : of(null);

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: GlobalConfigService,
          useValue: {
            appFeatures: signal({ ...DEFAULT_GLOBAL_CONFIG.appFeatures, ...over }),
          },
        },
        {
          provide: LayoutService,
          useValue: {
            isShowNotes: signal(false),
            isShowIssuePanel: signal(false),
            isShowScheduleDayPanel: signal(false),
          },
        },
        { provide: PluginBridgeService, useValue: { sidePanelButtons: signal(buttons) } },
        { provide: Store, useValue: { select, dispatch } },
      ],
    });
    return TestBed.inject(SidePanelEntriesService);
  };

  const plugin = (pluginId: string, onClick = (): void => {}): PluginSidePanelBtnCfg => ({
    pluginId,
    label: pluginId,
    icon: 'extension',
    onClick,
  });

  it('counts plugin panels and enabled built-in panels', () => {
    expect(setup({}).itemCount()).toBe(3);
    expect(setup({ isIssuesPanelEnabled: false }, [plugin('p1')]).itemCount()).toBe(3);
    expect(
      setup({
        isSchedulerEnabled: false,
        isIssuesPanelEnabled: false,
        isProjectNotesEnabled: false,
      }).itemCount(),
    ).toBe(0);
  });

  it('names the active plugin only while its panel is shown', () => {
    const service = setup({}, [plugin('p1'), plugin('p2')]);

    activePluginId$.next('p2');
    expect(service.activePluginButton()).toBeNull();

    isShowPluginPanel$.next(true);
    expect(service.activePluginButton()?.pluginId).toBe('p2');
  });

  it('names no plugin when the shown panel belongs to an uninstalled one', () => {
    const service = setup({}, [plugin('p1')]);

    activePluginId$.next('gone');
    isShowPluginPanel$.next(true);

    expect(service.activePluginButton()).toBeNull();
  });

  it('toggles a plugin panel and runs its click handler', () => {
    const onClick = jasmine.createSpy('onClick');
    const service = setup({}, [plugin('p1', onClick)]);

    service.togglePlugin(plugin('p1', onClick));

    expect(dispatch).toHaveBeenCalledWith(togglePluginPanel('p1'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

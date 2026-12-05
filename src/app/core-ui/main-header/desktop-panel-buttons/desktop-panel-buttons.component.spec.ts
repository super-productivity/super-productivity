import { NO_ERRORS_SCHEMA, WritableSignal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateModule } from '@ngx-translate/core';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { Store } from '@ngrx/store';
import { BehaviorSubject, of } from 'rxjs';

import { DesktopPanelButtonsComponent } from './desktop-panel-buttons.component';
import { GlobalConfigService } from '../../../features/config/global-config.service';
import { LayoutService } from '../../layout/layout.service';
import { PluginBridgeService } from '../../../plugins/plugin-bridge.service';
import { PluginIconComponent } from '../../../plugins/ui/plugin-icon/plugin-icon.component';
import { SidePanelMenuComponent } from '../../side-panel-menu/side-panel-menu.component';
import { togglePluginPanel } from '../../layout/store/layout.actions';
import {
  selectActivePluginId,
  selectIsShowPluginPanel,
} from '../../layout/store/layout.reducer';
import { DEFAULT_GLOBAL_CONFIG } from '../../../features/config/default-global-config.const';
import { AppFeaturesConfig } from '../../../features/config/global-config.model';
import { PluginSidePanelBtnCfg } from '../../../plugins/plugin-api.model';

/**
 * The right panels are one control on desktop: a lone panel keeps its own
 * toggle, several share one button that lists them, and with one open that
 * button closes it in a click -- what the per-panel toggles did before.
 */
describe('DesktopPanelButtonsComponent', () => {
  type LayoutToggle = 'toggleScheduleDayPanel' | 'toggleAddTaskPanel' | 'toggleNotes';
  type LayoutShowSignal = 'isShowScheduleDayPanel' | 'isShowIssuePanel' | 'isShowNotes';

  /** Feature flag → its item, what it toggles, its state, and its icon. */
  const PANELS: ReadonlyArray<
    [keyof AppFeaturesConfig, string, LayoutToggle, LayoutShowSignal, string]
  > = [
    [
      'isSchedulerEnabled',
      '.e2e-toggle-schedule-day-panel',
      'toggleScheduleDayPanel',
      'isShowScheduleDayPanel',
      'schedule',
    ],
    [
      'isIssuesPanelEnabled',
      '.e2e-toggle-issue-provider-panel',
      'toggleAddTaskPanel',
      'isShowIssuePanel',
      'webhook',
    ],
    [
      'isProjectNotesEnabled',
      '.e2e-toggle-notes-btn',
      'toggleNotes',
      'isShowNotes',
      'comment',
    ],
  ];

  const NONE: Partial<AppFeaturesConfig> = {
    isSchedulerEnabled: false,
    isIssuesPanelEnabled: false,
    isProjectNotesEnabled: false,
  };

  let fixture: ComponentFixture<DesktopPanelButtonsComponent>;
  let layout: Record<LayoutShowSignal, WritableSignal<boolean>> &
    Record<LayoutToggle, jasmine.Spy>;
  let dispatch: jasmine.Spy;
  let activePluginId$: BehaviorSubject<string | null>;
  let isShowPluginPanel$: BehaviorSubject<boolean>;

  const render = async (
    over: Partial<AppFeaturesConfig>,
    sidePanelButtons: PluginSidePanelBtnCfg[] = [],
  ): Promise<HTMLElement> => {
    layout = {
      isShowScheduleDayPanel: signal(false),
      isShowIssuePanel: signal(false),
      isShowNotes: signal(false),
      toggleScheduleDayPanel: jasmine.createSpy('toggleScheduleDayPanel'),
      toggleAddTaskPanel: jasmine.createSpy('toggleAddTaskPanel'),
      toggleNotes: jasmine.createSpy('toggleNotes'),
    };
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
    await TestBed.configureTestingModule({
      imports: [
        TranslateModule.forRoot(),
        NoopAnimationsModule,
        DesktopPanelButtonsComponent,
      ],
      providers: [
        {
          provide: GlobalConfigService,
          useValue: {
            appFeatures: signal({ ...DEFAULT_GLOBAL_CONFIG.appFeatures, ...over }),
          },
        },
        { provide: LayoutService, useValue: layout },
        {
          provide: PluginBridgeService,
          useValue: { sidePanelButtons: signal(sidePanelButtons) },
        },
        { provide: Store, useValue: { select, dispatch } },
      ],
    })
      // `plugin-icon` reaches the whole plugin runtime through DI; these specs
      // are about which control shows and what it toggles, not how it is drawn.
      .overrideComponent(DesktopPanelButtonsComponent, {
        remove: { imports: [PluginIconComponent] },
        add: { schemas: [NO_ERRORS_SCHEMA] },
      })
      .overrideComponent(SidePanelMenuComponent, {
        remove: { imports: [PluginIconComponent] },
        add: { schemas: [NO_ERRORS_SCHEMA] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(DesktopPanelButtonsComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  const trigger = (host: HTMLElement): HTMLElement | null =>
    host.querySelector<HTMLElement>('.e2e-side-panel-trigger');
  const openMenu = (): HTMLElement | null => document.querySelector('.side-panel-menu');

  afterEach(() => {
    // mat-menu renders into an overlay on document.body, which outlives the
    // fixture -- without this the next test reads the previous test's menu.
    fixture?.destroy();
    document
      .querySelectorAll('.cdk-overlay-container')
      .forEach((el) => (el.innerHTML = ''));
  });

  PANELS.forEach(([flag, sel, toggle, isShow]) => {
    it(`shows a lone panel as its own toggle — ${flag}`, async () => {
      const host = await render({ ...NONE, [flag]: true });

      const btn = host.querySelector<HTMLElement>(`button.panel-btn${sel}`);
      expect(trigger(host)).toBeNull();
      expect(btn).toBeTruthy();

      btn!.click();
      expect(layout[toggle]).toHaveBeenCalledTimes(1);
      expect(openMenu()).toBeNull();

      layout[isShow].set(true);
      fixture.detectChanges();
      expect(btn!.classList).toContain('isActive');
    });
  });

  it('shows a lone plugin panel as its own toggle', async () => {
    const onClick = jasmine.createSpy('onClick');
    const host = await render(NONE, [
      { pluginId: 'p1', label: 'Doc Mode', icon: 'description', onClick },
    ]);

    const btn = host.querySelector<HTMLElement>('button.panel-btn');
    expect(trigger(host)).toBeNull();
    expect(btn?.querySelector('plugin-icon')).toBeTruthy();

    btn!.click();
    expect(dispatch).toHaveBeenCalledWith(togglePluginPanel('p1'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('shows nothing when no panel is enabled', async () => {
    const host = await render(NONE);

    expect(host.querySelector('button')).toBeNull();
  });

  const menuCases: Array<[string, Partial<AppFeaturesConfig>, string[]]> = [
    [
      'all three enabled',
      {},
      [
        '.e2e-toggle-schedule-day-panel',
        '.e2e-toggle-issue-provider-panel',
        '.e2e-toggle-notes-btn',
      ],
    ],
    [
      'schedule and notes',
      { isIssuesPanelEnabled: false },
      ['.e2e-toggle-schedule-day-panel', '.e2e-toggle-notes-btn'],
    ],
  ];

  menuCases.forEach(([name, over, expected]) => {
    it(`groups several panels behind one button — ${name}`, async () => {
      const host = await render(over);

      expect(host.querySelectorAll('button').length).toBe(1);
      trigger(host)!.click();
      fixture.detectChanges();

      const menu = openMenu();
      expect(menu).toBeTruthy();
      const listed = PANELS.map(([, sel]) => sel).filter(
        (sel) => !!menu!.querySelector(sel),
      );
      expect(listed).toEqual(expected);
    });
  });

  it('lists a plugin panel next to a built-in one', async () => {
    const host = await render({ ...NONE, isProjectNotesEnabled: true }, [
      { pluginId: 'p1', label: 'Doc Mode', icon: 'description', onClick: () => {} },
    ]);

    trigger(host)!.click();
    fixture.detectChanges();

    expect(openMenu()?.querySelector('plugin-icon')).toBeTruthy();
    expect(openMenu()?.querySelector('.e2e-toggle-notes-btn')).toBeTruthy();
  });

  it('opens a panel from the menu', async () => {
    const host = await render({});

    trigger(host)!.click();
    fixture.detectChanges();
    openMenu()!.querySelector<HTMLElement>('.e2e-toggle-notes-btn')!.click();

    expect(layout.toggleNotes).toHaveBeenCalledTimes(1);
  });

  PANELS.forEach(([, , toggle, isShow, icon]) => {
    it(`closes the open panel in one click — ${isShow}`, async () => {
      const host = await render({});
      layout[isShow].set(true);
      fixture.detectChanges();

      const btn = trigger(host)!;
      expect(btn.classList).toContain('isActive');
      expect(btn.textContent?.trim()).toBe(icon);

      btn.click();
      fixture.detectChanges();

      expect(layout[toggle]).toHaveBeenCalledTimes(1);
      expect(openMenu()).toBeNull();
    });
  });

  it('closes an open plugin panel in one click', async () => {
    const onClick = jasmine.createSpy('onClick');
    const host = await render({}, [
      { pluginId: 'p1', label: 'Doc Mode', icon: 'description', onClick },
    ]);
    activePluginId$.next('p1');
    isShowPluginPanel$.next(true);
    fixture.detectChanges();

    const btn = trigger(host)!;
    expect(btn.querySelector('plugin-icon')).toBeTruthy();

    btn.click();
    fixture.detectChanges();

    expect(dispatch).toHaveBeenCalledWith(togglePluginPanel('p1'));
    expect(openMenu()).toBeNull();
  });
});

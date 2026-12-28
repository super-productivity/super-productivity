import { TaskMultiDragService } from '../../features/tasks/task-multi-drag.service';
import { CUSTOM_ELEMENTS_SCHEMA, signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { Router } from '@angular/router';
import { DragDropRegistry } from '@angular/cdk/drag-drop';
import { CdkTrapFocus } from '@angular/cdk/a11y';
import { By } from '@angular/platform-browser';
import { provideTranslateService } from '@ngx-translate/core';
import { EMPTY, of, Subject } from 'rxjs';

import { MagicSideNavComponent } from './magic-side-nav.component';
import { MagicNavConfigService } from './magic-nav-config.service';
import { LayoutService } from '../layout/layout.service';
import { TaskService } from '../../features/tasks/task.service';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { ScheduleExternalDragService } from '../../features/schedule/schedule-week/schedule-external-drag.service';
import { NavActionItem, NavConfig, NavItem, NavPluginItem } from './magic-side-nav.model';
import { NavItemComponent } from './nav-item/nav-item.component';
import { NavMatMenuComponent } from './nav-mat-menu/nav-mat-menu.component';
import { HISTORY_STATE } from '../../app.constants';
import { LanguageService } from '../../core/language/language.service';

describe('MagicSideNavComponent', () => {
  let fixture: ComponentFixture<MagicSideNavComponent>;
  let isXs: ReturnType<typeof signal<boolean>>;
  let isRtl: ReturnType<typeof signal<boolean>>;
  let isMobileSideNavOpen: ReturnType<typeof signal<boolean>>;
  let focusSideNavTrigger: ReturnType<typeof signal<number>>;
  let toggleSideNavModeTrigger: ReturnType<typeof signal<number>>;
  let browserMatches: boolean;
  let navConfigServiceMock: {
    navConfig: ReturnType<typeof signal<NavConfig>>;
    areInitialTreesReady: ReturnType<typeof signal<boolean>>;
    isProjectsExpanded: ReturnType<typeof signal<boolean>>;
    isTagsExpanded: ReturnType<typeof signal<boolean>>;
    onNavItemClick: jasmine.Spy;
  };
  let routerMock: { events: typeof EMPTY; currentNavigation: jasmine.Spy };
  let pointerUp$: Subject<MouseEvent>;

  const navConfig: NavConfig = {
    items: [],
    fullModeByDefault: true,
    showLabels: true,
    resizable: false,
    minWidth: 190,
    maxWidth: 400,
    defaultWidth: 260,
    collapseThreshold: 150,
    expandThreshold: 180,
  };

  beforeEach(async () => {
    routerMock = {
      events: EMPTY,
      currentNavigation: jasmine.createSpy('currentNavigation').and.returnValue(null),
    };
    pointerUp$ = new Subject();
    isXs = signal(false);
    isRtl = signal(false);
    isMobileSideNavOpen = signal(false);
    focusSideNavTrigger = signal(0);
    toggleSideNavModeTrigger = signal(0);
    browserMatches = false;
    navConfigServiceMock = {
      navConfig: signal(navConfig),
      areInitialTreesReady: signal(false),
      isProjectsExpanded: signal(false),
      isTagsExpanded: signal(false),
      onNavItemClick: jasmine.createSpy('onNavItemClick'),
    };
    spyOn(window, 'matchMedia').and.callFake(
      () =>
        ({
          matches: browserMatches,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );

    await TestBed.configureTestingModule({
      imports: [MagicSideNavComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        {
          provide: TaskMultiDragService,
          useValue: {
            ids: () => [],
            selectedIds: () => new Set(),
            selectionSize: () => 0,
            start: () => {},
            clear: () => {},
            canDrop: () => false,
          },
        },
        {
          provide: MagicNavConfigService,
          useValue: navConfigServiceMock,
        },
        {
          provide: LayoutService,
          useValue: {
            isXs,
            focusSideNavTrigger,
            toggleSideNavModeTrigger,
            isMobileSideNavOpen,
            isPanelResizing: signal(false),
          },
        },
        { provide: LanguageService, useValue: { isLangRTL: isRtl } },
        {
          provide: TaskService,
          useValue: {
            focusFirstTaskIfVisible: jasmine.createSpy('focusFirstTaskIfVisible'),
          },
        },
        {
          provide: DataInitStateService,
          useValue: { isAllDataLoadedInitially$: of(false) },
        },
        { provide: Router, useValue: routerMock },
        { provide: DragDropRegistry, useValue: { pointerUp: pointerUp$ } },
        {
          provide: ScheduleExternalDragService,
          useValue: {
            activeTask: signal(null),
            activeDragRef: signal(null),
            setActiveTask: jasmine.createSpy('setActiveTask'),
            setCancelNextDrop: jasmine.createSpy('setCancelNextDrop'),
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
  });

  it('uses the shared layout breakpoint signal as its mobile source of truth', () => {
    isXs.set(true);
    browserMatches = false;

    fixture = TestBed.createComponent(MagicSideNavComponent);

    expect(fixture.componentInstance.isMobile()).toBe(true);
  });

  it('reports the open mobile drawer to the layout service', () => {
    isXs.set(true);
    browserMatches = true;
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.detectChanges();
    expect(isMobileSideNavOpen()).toBe(false);

    jasmine.clock().install();
    try {
      fixture.componentInstance.toggleMobileNav();
      fixture.detectChanges();
      expect(isMobileSideNavOpen()).toBe(true);

      jasmine.clock().tick(300);
      fixture.componentInstance.toggleMobileNav();
      fixture.detectChanges();
      expect(isMobileSideNavOpen()).toBe(false);
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('renders the window drag strip above the desktop nav', () => {
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.detectChanges();

    const strip = fixture.nativeElement.querySelector(
      '.title-bar-drag-strip',
    ) as HTMLElement | null;

    expect(strip).not.toBeNull();
    expect(strip!.getAttribute('aria-hidden')).toBe('true');
  });

  it('omits the window drag strip on mobile, where the nav is a drawer', () => {
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.title-bar-drag-strip')).toBeNull();
  });

  it('exposes the open mobile drawer as labelled navigation with a focus trap', () => {
    isXs.set(true);
    browserMatches = true;
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.componentInstance.showMobileMenuOverlay.set(true);
    fixture.detectChanges();

    const drawer = fixture.nativeElement.querySelector(
      '.nav-sidenav',
    ) as HTMLElement | null;

    expect(drawer).not.toBeNull();
    expect(drawer!.tagName).toBe('NAV');
    expect(drawer!.getAttribute('role')).toBeNull();
    expect(drawer!.getAttribute('aria-modal')).toBeNull();
    expect(drawer!.getAttribute('aria-hidden')).toBeNull();
    expect(drawer!.getAttribute('aria-label')).toBeTruthy();
    expect(
      fixture.debugElement.query(By.directive(CdkTrapFocus)).injector.get(CdkTrapFocus)
        .enabled,
    ).toBe(true);
  });

  it('shifts the native mobile drawer below the top safe area', () => {
    const wasNativeMobile = document.body.classList.contains('isNativeMobile');
    document.body.classList.add('isNativeMobile');
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    (fixture.nativeElement as HTMLElement).style.setProperty('--safe-area-top', '24px');
    fixture.componentInstance.showMobileMenuOverlay.set(true);
    fixture.detectChanges();

    try {
      const drawer = fixture.nativeElement.querySelector('.nav-sidenav') as HTMLElement;
      expect(getComputedStyle(drawer).top).toBe('24px');
    } finally {
      document.body.classList.toggle('isNativeMobile', wasNativeMobile);
    }
  });

  it('does not render the mobile drawer during boot', () => {
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.nav-sidenav')).toBeNull();
    expect(fixture.debugElement.query(By.directive(CdkTrapFocus))).toBeNull();
  });

  // Otherwise the first tap after each app start builds every row (#10820).
  it('renders the closed mobile drawer once idle after the nav data loaded', () => {
    let onIdle: (() => void) | undefined;
    spyOn(window, 'requestIdleCallback').and.callFake((cb: IdleRequestCallback) => {
      onIdle = () => cb({ didTimeout: false, timeRemaining: () => 50 });
      return 1;
    });
    TestBed.overrideProvider(DataInitStateService, {
      useValue: { isAllDataLoadedInitially$: of(true) },
    });
    navConfigServiceMock.areInitialTreesReady.set(true);
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.nav-sidenav')).toBeNull();
    expect(onIdle).toBeDefined();

    onIdle!();
    fixture.detectChanges();

    const drawer = fixture.nativeElement.querySelector('.nav-sidenav') as HTMLElement;
    expect(drawer).not.toBeNull();
    expect(drawer.getAttribute('aria-hidden')).toBe('true');
    expect(fixture.componentInstance.showMobileMenuOverlay()).toBe(false);
    expect(
      fixture.debugElement.query(By.directive(CdkTrapFocus)).injector.get(CdkTrapFocus)
        .enabled,
    ).toBe(false);
  });

  // Kept after the first open so reopening skips rebuilding every row (#10820).
  it('keeps the closed mobile drawer unfocusable with its focus trap disabled', async () => {
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.componentInstance.showMobileMenuOverlay.set(true);
    fixture.detectChanges();
    fixture.componentInstance.showMobileMenuOverlay.set(false);
    fixture.detectChanges();
    // The hidden state style lands when the (noop) leave animation finishes.
    await fixture.whenStable();

    const drawer = fixture.nativeElement.querySelector('.nav-sidenav') as HTMLElement;
    // Stands in for a nav row; the test bed loads no nav data.
    const row = document.createElement('button');
    drawer.appendChild(row);
    expect(drawer.contains(document.activeElement)).toBe(false);
    // content-visibility hides only the rows; the empty landmark must go too.
    expect(drawer.getAttribute('aria-hidden')).toBe('true');
    row.focus();

    expect(document.activeElement).not.toBe(row);
    expect(
      fixture.debugElement.query(By.directive(CdkTrapFocus)).injector.get(CdkTrapFocus)
        .enabled,
    ).toBe(false);
  });

  it('restores focus to the opener when the mobile drawer closes', async () => {
    isXs.set(true);
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    try {
      opener.focus();
      fixture = TestBed.createComponent(MagicSideNavComponent);
      fixture.detectChanges();
      fixture.componentInstance.showMobileMenuOverlay.set(true);
      fixture.detectChanges();
      await fixture.whenStable();
      // The test bed loads no nav rows to auto-focus; move focus in by hand.
      const nav = fixture.nativeElement.querySelector('.nav-sidenav') as HTMLElement;
      nav.tabIndex = -1;
      nav.focus();
      expect(document.activeElement).toBe(nav);

      fixture.componentInstance.showMobileMenuOverlay.set(false);
      fixture.detectChanges();

      expect(document.activeElement).toBe(opener);
    } finally {
      opener.remove();
    }
  });

  it('keeps focus in the nav when the open mobile drawer becomes the desktop nav', async () => {
    isXs.set(true);
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    try {
      opener.focus();
      fixture = TestBed.createComponent(MagicSideNavComponent);
      fixture.componentInstance.showMobileMenuOverlay.set(true);
      fixture.detectChanges();
      await fixture.whenStable();
      const nav = fixture.nativeElement.querySelector('.nav-sidenav') as HTMLElement;
      nav.tabIndex = -1;
      nav.focus();

      isXs.set(false);
      fixture.detectChanges();

      expect(document.activeElement).toBe(nav);
    } finally {
      opener.remove();
    }
  });

  it('shows the desktop nav normally after the mobile drawer was rendered', async () => {
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.componentInstance.showMobileMenuOverlay.set(true);
    fixture.detectChanges();
    fixture.componentInstance.showMobileMenuOverlay.set(false);
    fixture.detectChanges();
    await fixture.whenStable();

    isXs.set(false);
    fixture.detectChanges();
    await fixture.whenStable();

    const nav = fixture.nativeElement.querySelector('.nav-sidenav') as HTMLElement;
    expect(nav.style.transform).not.toContain('translateX(100%)');
    expect(nav.style.contentVisibility).not.toBe('hidden');
    expect(nav.style.visibility).not.toBe('hidden');
    expect(nav.getAttribute('aria-hidden')).toBeNull();
  });

  it('times the repeated-tap guard from the drawer render, not the tap', () => {
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.detectChanges();
    // A fake clock cannot make the render slow, so check the ordering instead:
    // the window must not start counting before the drawer is on screen.
    const setTimeoutSpy = spyOn(window, 'setTimeout').and.callThrough();
    const guardTimers = (): number =>
      setTimeoutSpy.calls.all().filter((call) => call.args[1] === 300).length;

    fixture.componentInstance.toggleMobileNav();
    expect(guardTimers()).toBe(0);

    fixture.detectChanges();
    expect(guardTimers()).toBe(1);
  });

  it('ignores repeated taps while the mobile drawer is opening (#10820)', () => {
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.detectChanges();
    jasmine.clock().install();
    try {
      fixture.componentInstance.toggleMobileNav();
      fixture.detectChanges();
      const drawer = fixture.nativeElement.querySelector('.nav-sidenav') as HTMLElement;

      fixture.componentInstance.toggleMobileNav();
      fixture.detectChanges();
      expect(fixture.componentInstance.showMobileMenuOverlay()).toBe(true);
      expect(drawer.style.pointerEvents).toBe('none');

      jasmine.clock().tick(300);
      fixture.detectChanges();
      expect(drawer.style.pointerEvents).toBe('');
      fixture.componentInstance.toggleMobileNav();
      expect(fixture.componentInstance.showMobileMenuOverlay()).toBe(false);
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('still closes the opening mobile drawer on back or Escape', () => {
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.detectChanges();
    jasmine.clock().install();
    try {
      fixture.componentInstance.toggleMobileNav();
      fixture.detectChanges();
      // The popstate already consumed the drawer's history entry: ignoring it
      // would leave the drawer open and send the next back press to the app.
      window.dispatchEvent(new PopStateEvent('popstate'));
      expect(fixture.componentInstance.showMobileMenuOverlay()).toBe(false);
      // A deliberate reopen right after must not be taken for a repeated tap.
      fixture.componentInstance.toggleMobileNav();
      expect(fixture.componentInstance.showMobileMenuOverlay()).toBe(true);
      fixture.componentInstance.showMobileMenuOverlay.set(false);
      fixture.detectChanges();

      jasmine.clock().tick(300);
      fixture.componentInstance.toggleMobileNav();
      fixture.detectChanges();
      const drawer = fixture.nativeElement.querySelector('.nav-sidenav') as HTMLElement;
      drawer.tabIndex = -1;
      drawer.focus();
      drawer.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(fixture.componentInstance.showMobileMenuOverlay()).toBe(false);
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('reopens on the next tap after an item click closed the opening drawer', () => {
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.detectChanges();
    fixture.componentInstance.toggleMobileNav();
    fixture.detectChanges();

    fixture.componentInstance.onItemClick({
      id: 'test-action',
      label: 'Test action',
      icon: 'bug_report',
      type: 'action',
      action: () => undefined,
    });
    expect(fixture.componentInstance.showMobileMenuOverlay()).toBe(false);

    fixture.componentInstance.toggleMobileNav();
    expect(fixture.componentInstance.showMobileMenuOverlay()).toBe(true);
  });

  it('closes the mobile drawer on Escape', () => {
    isXs.set(true);
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.componentInstance.showMobileMenuOverlay.set(true);
    fixture.detectChanges();

    const drawer = fixture.nativeElement.querySelector('.nav-sidenav') as HTMLElement;
    drawer.tabIndex = -1;
    drawer.focus();
    drawer.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(fixture.componentInstance.showMobileMenuOverlay()).toBe(false);
  });

  describe('mobile drawer history entry', () => {
    let backSpy: jasmine.Spy;

    beforeEach(() => {
      isXs.set(true);
      backSpy = spyOn(window.history, 'back');
      window.history.replaceState({ [HISTORY_STATE.MOBILE_NAVIGATION]: true }, '');
    });

    afterEach(() => {
      window.history.replaceState(null, '');
    });

    it('pops the drawer entry when the drawer closes without navigating', () => {
      fixture = TestBed.createComponent(MagicSideNavComponent);

      fixture.componentInstance.syncMobileNavHistory(false);

      expect(backSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps the drawer entry while a nav tap is navigating', () => {
      // The popstate from back() would cancel the in-flight navigation.
      routerMock.currentNavigation.and.returnValue({ id: 1 });
      fixture = TestBed.createComponent(MagicSideNavComponent);

      fixture.componentInstance.syncMobileNavHistory(false);

      expect(backSpy).not.toHaveBeenCalled();
    });
  });

  // The list it left takes a drop outside of all lists.
  it('cancels the drop of a subtask on a project', () => {
    const project = document.createElement('nav-item');
    project.setAttribute('data-project-id', 'P');
    spyOn(document, 'elementsFromPoint').and.returnValue([project]);
    const drag = TestBed.inject(ScheduleExternalDragService);
    (drag.activeTask as WritableSignal<unknown>).set({ id: 'S', parentId: 'R' });
    fixture = TestBed.createComponent(MagicSideNavComponent);
    fixture.detectChanges();

    pointerUp$.next(new MouseEvent('mouseup', { clientX: 5, clientY: 5 }));

    expect(drag.setCancelNextDrop).toHaveBeenCalledOnceWith(true);
  });

  describe('layout shortcut triggers', () => {
    // LayoutService outlives the nav, which is rebuilt when focus mode closes;
    // a press from before the rebuild must not replay on the new instance.
    it('does not replay an earlier Ctrl+B or Shift+D press on creation', async () => {
      const toggleModeSpy = spyOn(MagicSideNavComponent.prototype, 'toggleSideNavMode');
      const toggleFocusSpy = spyOn(MagicSideNavComponent.prototype, 'toggleNavFocus');
      toggleSideNavModeTrigger.set(1);
      focusSideNavTrigger.set(1);

      fixture = TestBed.createComponent(MagicSideNavComponent);
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));

      expect(toggleModeSpy).not.toHaveBeenCalled();
      expect(toggleFocusSpy).not.toHaveBeenCalled();
    });

    it('reacts to presses made after creation', async () => {
      const toggleModeSpy = spyOn(MagicSideNavComponent.prototype, 'toggleSideNavMode');
      const toggleFocusSpy = spyOn(MagicSideNavComponent.prototype, 'toggleNavFocus');
      toggleSideNavModeTrigger.set(1);
      focusSideNavTrigger.set(1);
      fixture = TestBed.createComponent(MagicSideNavComponent);
      fixture.detectChanges();

      toggleSideNavModeTrigger.set(2);
      focusSideNavTrigger.set(2);
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));

      expect(toggleModeSpy).toHaveBeenCalledTimes(1);
      expect(toggleFocusSpy).toHaveBeenCalledTimes(1);
    });
  });

  // Search, Help and Settings sat below the whole tag list, so on a phone with a
  // few tags Settings was already scrolled off-screen.
  describe('app items below the bottom separator', () => {
    const items: NavItem[] = [
      {
        type: 'route',
        id: 'planner',
        label: 'Planner',
        icon: 'edit_calendar',
        route: '/planner',
      },
      { type: 'separator', id: 'sep-3', mtAuto: true },
      { type: 'route', id: 'search', label: 'Search', icon: 'search', route: '/search' },
      { type: 'menu', id: 'help', label: 'Help', icon: 'help_center', children: [] },
      {
        type: 'route',
        id: 'settings',
        label: 'Settings',
        icon: 'settings',
        route: '/config',
        tourClass: 'tour-settingsMenuBtn',
      },
    ];

    const renderNav = (isMobile: boolean): HTMLElement => {
      // Rows are stubbed: this checks where each item lands, not how a row renders.
      TestBed.overrideComponent(MagicSideNavComponent, {
        remove: { imports: [NavItemComponent, NavMatMenuComponent] },
        add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
      });
      TestBed.overrideProvider(DataInitStateService, {
        useValue: { isAllDataLoadedInitially$: of(true) },
      });
      navConfigServiceMock.areInitialTreesReady.set(true);
      navConfigServiceMock.navConfig.set({ ...navConfig, items });
      isXs.set(isMobile);
      fixture = TestBed.createComponent(MagicSideNavComponent);
      fixture.componentInstance.showMobileMenuOverlay.set(isMobile);
      fixture.detectChanges();
      return fixture.nativeElement as HTMLElement;
    };

    const routesIn = (root: Element | null): (string | undefined)[] =>
      Array.from(root?.querySelectorAll('nav-item') ?? []).map(
        (el) => (el as unknown as { navRoute?: string }).navRoute,
      );

    it('pins them in a footer of the mobile drawer, outside the scrolling list', () => {
      const el = renderNav(true);
      const footer = el.querySelector('.nav-footer');

      expect(routesIn(el.querySelector('.nav-list'))).toEqual(['/planner']);
      expect(routesIn(footer)).toEqual(['/search', '/config']);
      expect(footer?.querySelectorAll('nav-mat-menu').length).toBe(1);
      expect(el.querySelector('.nav-list nav-mat-menu')).toBeNull();
    });

    it('keeps them at the end of the list on desktop', () => {
      const el = renderNav(false);

      expect(el.querySelector('.nav-footer')).toBeNull();
      expect(routesIn(el.querySelector('.nav-list'))).toEqual([
        '/planner',
        '/search',
        '/config',
      ]);
      expect(el.querySelectorAll('.nav-list nav-mat-menu').length).toBe(1);
    });

    it('lets the arrow keys walk from the list into the footer on mobile', () => {
      const el = renderNav(true);
      // The rows are stubbed: give each the focusable link a real row renders.
      const links = Array.from(el.querySelectorAll('nav-item, nav-mat-menu')).map(
        (row) => {
          const link = document.createElement('a');
          link.className = 'nav-link';
          link.tabIndex = 0;
          row.appendChild(link);
          return link;
        },
      );
      const [planner, search] = links;

      planner.focus();
      fixture.componentInstance.onNavKeyDown(
        new KeyboardEvent('keydown', { key: 'ArrowDown' }),
      );

      expect(document.activeElement).toBe(search);
    });

    it('moves them back into the list when the window grows past phone width', () => {
      const el = renderNav(true);
      isXs.set(false);
      fixture.detectChanges();

      expect(el.querySelector('.nav-footer')).toBeNull();
      expect(routesIn(el.querySelector('.nav-list'))).toEqual([
        '/planner',
        '/search',
        '/config',
      ]);
    });
  });

  describe('resize drag direction', () => {
    const drag = (fromX: number, toX: number): number => {
      navConfigServiceMock.navConfig.set({ ...navConfig, resizable: true });
      fixture = TestBed.createComponent(MagicSideNavComponent);
      fixture.detectChanges();
      const component = fixture.componentInstance;
      const startWidth = component.currentWidth();
      component.onResizeStart(new MouseEvent('mousedown', { clientX: fromX }));
      try {
        document.dispatchEvent(new MouseEvent('mousemove', { clientX: toX }));
        return component.currentWidth() - startWidth;
      } finally {
        document.dispatchEvent(new MouseEvent('mouseup'));
      }
    };

    it('widens when dragged right in LTR', () => {
      expect(drag(300, 340)).toBe(40);
    });

    it('widens when dragged left in RTL', () => {
      isRtl.set(true);
      expect(drag(300, 260)).toBe(40);
    });
  });

  describe('onItemClick', () => {
    it('dispatches action items to the service without executing them directly', () => {
      fixture = TestBed.createComponent(MagicSideNavComponent);
      const action = jasmine.createSpy('action');
      const item: NavActionItem = {
        id: 'test-action',
        label: 'Test action',
        icon: 'bug_report',
        type: 'action',
        action,
      };

      fixture.componentInstance.onItemClick(item);

      expect(action).not.toHaveBeenCalled();
      expect(navConfigServiceMock.onNavItemClick).toHaveBeenCalledOnceWith(item);
    });

    it('dispatches plugin items to the service without executing them directly', () => {
      fixture = TestBed.createComponent(MagicSideNavComponent);
      const action = jasmine.createSpy('pluginAction');
      const item: NavPluginItem = {
        id: 'test-plugin',
        label: 'Test plugin',
        icon: 'extension',
        type: 'plugin',
        pluginId: 'test-plugin',
        action,
      };

      fixture.componentInstance.onItemClick(item);

      expect(action).not.toHaveBeenCalled();
      expect(navConfigServiceMock.onNavItemClick).toHaveBeenCalledOnceWith(item);
    });
  });
});

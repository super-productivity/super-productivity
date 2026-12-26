import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { NavigationEnd, Router, RouterModule } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatMenuModule, MatMenuTrigger } from '@angular/material/menu';
import { TranslatePipe } from '@ngx-translate/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { filter, map } from 'rxjs/operators';

import { LayoutService } from '../layout/layout.service';
import { PluginBridgeService } from '../../plugins/plugin-bridge.service';
import { PluginIconComponent } from '../../plugins/ui/plugin-icon/plugin-icon.component';
import { Store } from '@ngrx/store';
import { togglePluginPanel } from '../layout/store/layout.actions';
import {
  selectActivePluginId,
  selectIsShowPluginPanel,
} from '../layout/store/layout.reducer';
import { TODAY_TAG } from '../../features/tag/tag.const';
import { T } from '../../t.const';
import { WorkContextService } from '../../features/work-context/work-context.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { LongPressDirective } from '../../ui/longpress/longpress.directive';
import { performHapticFeedback } from '../../util/haptic-feedback';
import {
  BottomNavSlotKey,
  BottomNavSlotOption,
  findBottomNavSlot,
  getAvailableBottomNavSlotOptions,
  getBottomNavSlotPickerOptions,
  isBottomNavSlotActive,
  readStoredBottomNavSlot,
  resolveBottomNavSlot,
  writeStoredBottomNavSlot,
} from './mobile-bottom-nav-slot';
import { selectAllBoards } from '../../features/boards/store/boards.selectors';

// Views without tasks, where adding one has no context (#8828).
const NO_TASKS_VIEW_URL =
  /^\/(?:config|donate|habits|archived-projects|(?:tag|project)\/[^/]+\/metrics)(?:[/?#]|$)/;

@Component({
  selector: 'mobile-bottom-nav',
  standalone: true,
  imports: [
    RouterModule,
    MatIconModule,
    MatButtonModule,
    MatTooltipModule,
    MatMenuModule,
    TranslatePipe,
    PluginIconComponent,
    LongPressDirective,
  ],
  templateUrl: './mobile-bottom-nav.component.html',
  styleUrls: ['./mobile-bottom-nav.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MobileBottomNavComponent {
  private readonly _layoutService = inject(LayoutService);
  private readonly _pluginBridge = inject(PluginBridgeService);
  private readonly _store = inject(Store);
  private readonly _workContextService = inject(WorkContextService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _router = inject(Router);
  private readonly _injector = inject(Injector);

  /** Slides the bar up as the app first shows it (the launch screen leaves its place empty). */
  isEntrance = input(false);

  readonly T = T;
  readonly TODAY_TAG = TODAY_TAG;
  readonly todayTagId = TODAY_TAG.id;
  readonly todayRoute = `/tag/${TODAY_TAG.id}/tasks`;

  // Services for template access
  readonly layoutService = this._layoutService;

  // Output events
  toggleMobileNavEvent = output<void>();

  // Plugin-related signals
  readonly sidePanelButtons = this._pluginBridge.sidePanelButtons;
  readonly activePluginId = toSignal(this._store.select(selectActivePluginId));
  readonly isShowPluginPanel = toSignal(this._store.select(selectIsShowPluginPanel));
  readonly hasProjectBacklog = toSignal(
    this._workContextService.activeWorkContext$.pipe(map((ac) => ac.isEnableBacklog)),
  );

  // Panel state signals from layout service
  readonly isShowNotes = this._layoutService.isShowNotes;
  readonly isShowIssuePanel = this._layoutService.isShowIssuePanel;
  readonly isShowScheduleDayPanel = this._layoutService.isShowScheduleDayPanel;
  readonly isIssuesPanelEnabled = computed(
    () => this._globalConfigService.appFeatures().isIssuesPanelEnabled,
  );
  readonly isProjectNotesEnabled = computed(
    () => this._globalConfigService.appFeatures().isProjectNotesEnabled,
  );
  readonly isScheduleDayPanelEnabled = computed(
    () => this._globalConfigService.appFeatures().isSchedulerEnabled,
  );

  // Second slot: configurable destination, Planner by default (#7637). The
  // panels button can be swapped for a destination the same way.
  private readonly _storedSlotIds = {
    primary: signal(readStoredBottomNavSlot('primary')),
    panels: signal(readStoredBottomNavSlot('panels')),
  };
  private readonly _views = toSignal(this._store.select(selectAllBoards));
  private readonly _slotSources = computed(() => ({
    pluginEntries: this._pluginBridge.menuEntries(),
    views: this._views() ?? [],
  }));
  readonly slot = computed(() =>
    resolveBottomNavSlot(
      this._storedSlotIds.primary(),
      this._globalConfigService.appFeatures(),
      this._slotSources(),
    ),
  );
  /** The panels button's destination; `null` while it shows the panels. */
  readonly panelsSlot = computed(() =>
    findBottomNavSlot(
      this._storedSlotIds.panels(),
      this._globalConfigService.appFeatures(),
      this._slotSources(),
    ),
  );
  /** Per slot: the destinations its picker offers and the checked one. */
  readonly slotPickers = computed(() => {
    const all = getAvailableBottomNavSlotOptions(
      this._globalConfigService.appFeatures(),
      this._slotSources(),
    );
    const primary = this.slot();
    const panels = this.panelsSlot();
    return {
      primary: {
        options: getBottomNavSlotPickerOptions(all, primary, panels),
        current: primary,
      },
      panels: {
        options: getBottomNavSlotPickerOptions(all, panels, primary),
        current: panels,
      },
    };
  });
  private readonly _url = toSignal(
    this._router.events.pipe(
      filter((ev): ev is NavigationEnd => ev instanceof NavigationEnd),
      map((ev) => ev.urlAfterRedirects),
    ),
    { initialValue: this._router.url },
  );
  readonly isShowAddTaskButton = computed(() => !NO_TASKS_VIEW_URL.test(this._url()));
  readonly isSlotActive = computed(() => isBottomNavSlotActive(this.slot(), this._url()));
  readonly isPanelsSlotActive = computed(() =>
    isBottomNavSlotActive(this.panelsSlot(), this._url()),
  );
  private readonly _slotMenuTrigger = viewChild('slotMenuTrigger', {
    read: MatMenuTrigger,
  });
  private readonly _panelsSlotMenuTrigger = viewChild('panelsSlotMenuTrigger', {
    read: MatMenuTrigger,
  });
  // `read` is required: on a mat-button the bare ref is the MatButton instance.
  private readonly _slotButton = viewChild('slotButton', { read: ElementRef });
  // Wraps whichever button the panels slot shows: a destination or a panel.
  private readonly _panelsSlotHost = viewChild('panelsSlotHost', { read: ElementRef });
  // A long-press must not also navigate when the press ends in a click.
  private _isSlotMenuGesture = false;

  /**
   * Below 600px this menu is the *only* route to every right-panel toggle --
   * `desktop-panel-buttons` is not rendered there at all. So every enabled
   * panel must be listed here and must count towards showing the button:
   * schedule was in neither, and `toggleScheduleDayPanel()` has no other
   * caller and no keyboard shortcut, so the panel was simply unreachable on a
   * phone.
   *
   * With exactly one entry the menu is skipped and that entry is rendered as
   * the nav button itself.
   */
  readonly sidePanelItemCount = computed(
    () =>
      this.sidePanelButtons().length +
      (this.isScheduleDayPanelEnabled() ? 1 : 0) +
      (this.isIssuesPanelEnabled() ? 1 : 0) +
      (this.isProjectNotesEnabled() ? 1 : 0),
  );

  /**
   * The panels button's default as the first entry of its picker: Panels, or
   * the one panel shown directly. `null` without panels, when the button is
   * hidden unless swapped.
   */
  readonly panelsDefault = computed(
    (): { icon: string; label: string; pluginId?: string } | null => {
      const count = this.sidePanelItemCount();
      const plugin = this.sidePanelButtons()[0];
      if (count === 0) {
        return null;
      }
      if (count > 1) {
        return { icon: 'bottom_panel_open', label: T.BN.PANELS };
      }
      if (plugin) {
        const { pluginId, label } = plugin;
        return { icon: plugin.icon || 'extension', label, pluginId };
      }
      if (this.isScheduleDayPanelEnabled()) {
        return { icon: 'schedule', label: T.BN.SHOW_SCHEDULE };
      }
      return this.isIssuesPanelEnabled()
        ? { icon: 'webhook', label: T.BN.ISSUES }
        : { icon: 'comment', label: T.MH.NOTES };
    },
  );

  // Navigation methods
  showAddTaskBar(): void {
    this._layoutService.showAddTaskBar();
  }

  toggleMobileNav(): void {
    this.toggleMobileNavEvent.emit();
  }

  onSlotPointerDown(): void {
    this._isSlotMenuGesture = false;
  }

  onSlotLongPress(key: BottomNavSlotKey): void {
    performHapticFeedback('longPress');
    this.openSlotMenu(key);
  }

  onSlotTouchEnd(ev: TouchEvent): void {
    // Lifting the finger would otherwise synthesize a click on the menu's
    // backdrop, which closes the menu that just opened.
    if (this._isSlotMenuGesture && ev.cancelable) {
      ev.preventDefault();
    }
  }

  openSlotMenu(key: BottomNavSlotKey): void {
    this._isSlotMenuGesture = true;
    const trigger =
      key === 'primary' ? this._slotMenuTrigger() : this._panelsSlotMenuTrigger();
    trigger?.openMenu();
  }

  onSlotClick(slot: BottomNavSlotOption): void {
    if (this._isSlotMenuGesture) {
      this._isSlotMenuGesture = false;
      return;
    }
    this._activateSlot(slot);
  }

  onSlotMenuClosed(key: BottomNavSlotKey): void {
    this._isSlotMenuGesture = false;
    // The trigger is a hidden anchor, so focus goes back to the slot itself.
    if (key === 'primary') {
      this._slotButton()?.nativeElement.focus();
      return;
    }
    const focusPanelsButton = (): void =>
      this._panelsSlotHost()?.nativeElement.querySelector('button')?.focus();
    focusPanelsButton();
    // A pick can swap the focused button for another one, which drops focus
    // to <body>; refocus once that renders, unless the destination took focus.
    afterNextRender(
      () => {
        if (document.activeElement === document.body) {
          focusPanelsButton();
        }
      },
      { injector: this._injector },
    );
  }

  /**
   * Rebinds a slot and opens the picked destination right away (#11604).
   * `null` gives the panels button back its panels.
   */
  selectSlot(key: BottomNavSlotKey, option: BottomNavSlotOption | null): void {
    this._storedSlotIds[key].set(option?.id ?? null);
    writeStoredBottomNavSlot(key, option?.id ?? null);
    if (option) {
      this._activateSlot(option);
    }
  }

  private _activateSlot(slot: BottomNavSlotOption): void {
    if (slot.kind === 'route') {
      this._router.navigateByUrl(slot.route);
    } else {
      slot.onClick();
    }
  }

  // Panel methods
  onPluginButtonClick(button: {
    pluginId: string;
    onClick?: () => void;
    label?: string;
    icon?: string;
  }): void {
    this._store.dispatch(togglePluginPanel(button.pluginId));

    if (button.onClick) {
      button.onClick();
    }
  }

  toggleIssuePanel(): void {
    this._layoutService.toggleAddTaskPanel();
  }

  toggleNotes(): void {
    this._layoutService.toggleNotes();
  }

  toggleScheduleDayPanel(): void {
    this._layoutService.toggleScheduleDayPanel();
  }
}

import { TaskPriorityIndicatorComponent } from '../task-priority-indicator/task-priority-indicator.component';
import { TASK_PRIORITY_LABEL_KEY, TASK_PRIORITY_LEVELS } from '../task-priority.const';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  MatMenu,
  MatMenuContent,
  MatMenuItem,
  MatMenuTrigger,
} from '@angular/material/menu';
import { MatIcon } from '@angular/material/icon';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatDivider } from '@angular/material/divider';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe } from '@ngx-translate/core';
import { filter, switchMap } from 'rxjs/operators';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { TranslateService, TranslateStore } from '@ngx-translate/core';
import { getPluralKey } from '../../../util/get-plural-key';
import { T } from '../../../t.const';
import { BulkSubmenu, TaskMultiSelectService } from '../task-multi-select.service';
import { TaskBulkActionService } from '../task-bulk-action.service';
import { TaskFocusService } from '../task-focus.service';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { MenuTreeService } from '../../menu-tree/menu-tree.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { DEFAULT_PROJECT_ICON } from '../../project/project.const';
import { ESTIMATE_OPTIONS } from '../add-task-bar/add-task-bar.const';
import { SelectOptionRowComponent } from '../../../ui/select-option-row/select-option-row.component';
import { getCommonProjectId } from '../task-bulk-action.util';
import { KeyboardConfig } from '@sp/keyboard-config';
import { isTouchActive } from '../../../util/input-intent';
import { MenuTouchFixDirective } from '../task-context-menu/menu-touch-fix.directive';
import { ProjectTitlePipe } from '../../../ui/pipes/project-title.pipe';

const EMPTY_KB = {} as KeyboardConfig;

/**
 * Sticky bar shown while tasks are multi-selected: clear, count, and one
 * "Actions" entry point to the bulk menu. Mounted once in the app layout so a
 * selection can never exist without a way to act on it. The same menu also
 * opens next to a selected row on right-click / Q (via requestMenuOpen).
 */
@Component({
  selector: 'task-multi-select-bar',
  templateUrl: './task-multi-select-bar.component.html',
  styleUrl: './task-multi-select-bar.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ProjectTitlePipe,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    MatMenuTrigger,
    MatIcon,
    MatButton,
    MatIconButton,
    MatDivider,
    MatTooltip,
    TranslatePipe,
    SelectOptionRowComponent,
    MenuTouchFixDirective,
    TaskPriorityIndicatorComponent,
  ],
})
export class TaskMultiSelectBarComponent {
  readonly multiSelect = inject(TaskMultiSelectService);
  readonly bulk = inject(TaskBulkActionService);
  private readonly _projectService = inject(ProjectService);
  private readonly _tagService = inject(TagService);
  private readonly _menuTreeService = inject(MenuTreeService);
  private readonly _workContextService = inject(WorkContextService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _translateService = inject(TranslateService);
  private readonly _translateStore = inject(TranslateStore);
  private readonly _router = inject(Router);
  private readonly _taskFocusService = inject(TaskFocusService);
  private readonly _closeBulkMenu = (): void => {
    this.actionsTrigger()?.closeMenu();
    this.positionedTrigger()?.closeMenu();
  };

  readonly T = T;
  readonly PRIORITY_LEVELS = TASK_PRIORITY_LEVELS;
  readonly PRIORITY_LABEL_KEY = TASK_PRIORITY_LABEL_KEY;
  readonly ESTIMATE_OPTIONS = ESTIMATE_OPTIONS;
  readonly DEFAULT_PROJECT_ICON = DEFAULT_PROJECT_ICON;

  readonly count = this.multiSelect.count;
  readonly tasksTitleKey = computed(() =>
    getPluralKey(
      this._translateService,
      this._translateStore,
      this.count(),
      'F.TASK.MULTI_SELECT.TASKS_TITLE',
    ),
  );
  readonly kb = computed<KeyboardConfig>(() =>
    isTouchActive() ? EMPTY_KB : (this._globalConfigService.cfg()?.keyboard ?? EMPTY_KB),
  );
  private readonly _activeWorkContext = toSignal(
    this._workContextService.activeWorkContext$,
  );
  readonly isShowBacklogBtns = computed(
    () => !!this._activeWorkContext()?.isEnableBacklog,
  );
  readonly toggleTagList = this._tagService.tagsNoMyDayAndNoListInTreeOrder;
  readonly projectFolderMap = computed(() => this._menuTreeService.projectFolderMap());
  readonly tagFolderMap = computed(() => this._menuTreeService.tagFolderMap());

  /** Exclude a project only when every selected task already lives in it. */
  private readonly _commonProjectId = computed(() =>
    getCommonProjectId(this.bulk.selectedTasks()),
  );
  readonly moveToProjectList = toSignal(
    toObservable(this._commonProjectId).pipe(
      switchMap((pid) => this._projectService.getProjectsWithoutIdInTreeOrder$(pid)),
    ),
    { initialValue: [] },
  );

  readonly menuPosition = signal<{ x: number; y: number }>({ x: 0, y: 0 });
  readonly positionedTrigger = viewChild('positionedTrigger', { read: MatMenuTrigger });
  readonly actionsTrigger = viewChild('actionsTrigger', { read: MatMenuTrigger });
  private readonly _estimateTrigger = viewChild('estimateTrigger', {
    read: MatMenuTrigger,
  });
  private readonly _tagTrigger = viewChild('tagTrigger', { read: MatMenuTrigger });
  private readonly _projectTrigger = viewChild('projectTrigger', {
    read: MatMenuTrigger,
  });

  constructor() {
    // Lifecycle of the selection: it belongs to one view, so it clears on
    // navigation, on work-context change and when this app-shell instance is
    // torn down (focus overlay). Wired here so the service itself stays a
    // dependency-free state holder.
    inject(DestroyRef).onDestroy(() => this.multiSelect.clear());
    this._router.events
      .pipe(
        filter((ev) => ev instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.multiSelect.clear());
    this._workContextService.activeWorkContextTypeAndId$
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.multiSelect.clear());

    effect(() => {
      if (!this.multiSelect.isSelecting()) {
        untracked(() => this._onSelectionEnded());
      }
    });

    effect(() => {
      const request = this.multiSelect.menuOpenRequest();
      if (!request) {
        return;
      }
      this.menuPosition.set(request);
      this.multiSelect.consumeMenuOpenRequest();
      // Let the trigger element move to its new position first; a clear in
      // between (Esc) must not open an empty menu.
      setTimeout(() => {
        if (!this.multiSelect.isActive()) {
          return;
        }
        this.positionedTrigger()?.openMenu();
        // A submenu shortcut (tags, project, estimate) goes straight to that
        // submenu, as it does for a single task. If the selection can't use it
        // (no trigger rendered), the bulk menu stays open instead.
        if (request.submenu) {
          const submenuTriggers: Record<BulkSubmenu, MatMenuTrigger | undefined> = {
            estimate: this._estimateTrigger(),
            tags: this._tagTrigger(),
            project: this._projectTrigger(),
          };
          submenuTriggers[request.submenu]?.openMenu();
        }
      });
    });
  }

  clear(): void {
    this.multiSelect.clear();
  }

  /**
   * The selection can end while the bulk menu is open, e.g. when a tag toggle
   * removes every selected task from the current tag's view. The bar and its
   * `actionsTrigger` are then removed, and Material disposes that trigger's menu
   * without emitting `closed`: a submenu it opened stays on screen (#11943) and
   * `onMenuClosed()` never runs. Do its work here. A menu opened at a row
   * (`positionedTrigger`) stays open and closes on its own.
   */
  private _onSelectionEnded(): void {
    if (this.positionedTrigger()?.menuOpen) {
      return;
    }
    for (const trigger of [
      this._estimateTrigger(),
      this._tagTrigger(),
      this._projectTrigger(),
    ]) {
      trigger?.closeMenu();
    }
    if (this._taskFocusService.closeActiveTaskContextMenu() === this._closeBulkMenu) {
      this._taskFocusService.closeActiveTaskContextMenu.set(null);
      this._taskFocusService.isTaskContextMenuOpen.set(false);
    }
    this.bulk.onSelectionEnded();
  }

  /**
   * Register the open bulk menu the way the task context menu does, so the
   * Android back button closes the menu first instead of clearing the
   * selection underneath it.
   */
  onMenuOpened(): void {
    this._taskFocusService.closeActiveTaskContextMenu.set(this._closeBulkMenu);
    this._taskFocusService.isTaskContextMenuOpen.set(true);
  }

  onMenuClosed(): void {
    if (this._taskFocusService.closeActiveTaskContextMenu() === this._closeBulkMenu) {
      this._taskFocusService.closeActiveTaskContextMenu.set(null);
      this._taskFocusService.isTaskContextMenuOpen.set(false);
    }
    this.bulk.onBulkMenuClosed();
    // Return keyboard focus to the anchor row so shortcuts keep working.
    const anchorId = this.multiSelect.anchorId();
    // A menu item may have opened a dialog; leave focus inside it.
    if (!anchorId || isTouchActive() || this._matDialog.openDialogs.length > 0) {
      return;
    }
    const rowEl = this.multiSelect.findLiveRowEl(anchorId);
    rowEl?.focus({ preventScroll: true });
  }
}

import { computed, inject, Injectable, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs/operators';
import { Store } from '@ngrx/store';
import { MatDialog } from '@angular/material/dialog';
import { TranslateService } from '@ngx-translate/core';
import { nanoid } from 'nanoid';
import { selectAllBoards } from './store/boards.selectors';
import { BoardsActions } from './store/boards.actions';
import { BoardCfg } from './boards.model';
import { DEFAULT_BOARD_CFG } from './boards.const';
import { getLayoutChanges, translateViewTitle, ViewLayout } from './boards.util';
import { createAllTasksList, isAllTasksList } from './all-tasks-view.util';
import { DialogConfirmComponent } from '../../ui/dialog-confirm/dialog-confirm.component';
import { T } from '../../t.const';
import { GlobalConfigService } from '../config/global-config.service';
import { AppFeaturesConfig } from '../config/global-config.model';
import { SnackService } from '../../core/snack/snack.service';

/**
 * Create, edit, duplicate and delete views (boards). Shared by the side menu,
 * the view page's empty state and the boards' own edit buttons.
 */
@Injectable({ providedIn: 'root' })
export class BoardsService {
  private _store = inject(Store);
  private _matDialog = inject(MatDialog);
  private _router = inject(Router);
  private _translateService = inject(TranslateService);
  private _globalConfigService = inject(GlobalConfigService);
  private _snackService = inject(SnackService);

  readonly boards = this._store.selectSignal(selectAllBoards);

  private readonly _url = toSignal(
    this._router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this._router.url },
  );
  /** Whether the page shown is a list of every open task. */
  readonly isAllTasksListOpen = computed(() => {
    const path = this._url().split(/[?#]/, 1)[0];
    return this.boards().some(
      (board) => path === `/boards/${board.id}` && isAllTasksList(board),
    );
  });

  /**
   * A view just created here (Create, Save as view, Duplicate) that the view
   * page hasn't shown yet: it enters with an arrival motion. Local only.
   */
  private readonly _arrivalId = signal<string | null>(null);
  readonly arrivalId = this._arrivalId.asReadonly();

  /** The view page showed the arrival (or never will). */
  clearArrival(): void {
    this._arrivalId.set(null);
  }

  // The edit dialog is loaded on demand: the side menu, which is always
  // loaded, uses this service too.
  /** Opens the create dialog, empty or prefilled (e.g. "Save as view"). */
  async createBoard(
    board: BoardCfg = DEFAULT_BOARD_CFG,
    hints: string[] = [],
  ): Promise<void> {
    const { DialogBoardEditComponent } =
      await import('./dialog-board-edit/dialog-board-edit.component');
    this._matDialog
      .open(DialogBoardEditComponent, {
        restoreFocus: true,
        panelClass: 'fullscreen-xs-dialog',
        data: { board, isCreate: true, hints },
      })
      .afterClosed()
      .subscribe((boardId?: string) => {
        if (boardId) {
          // "Save as view" is offered while Views are off: saving one turns
          // them on, so the new view has its place in the menu.
          this._enableViews();
          this._openCreated(boardId);
        }
      });
  }

  // A second click or shortcut press while the dialog's code loads would
  // open a second editor.
  private _isOpeningEditor = false;

  /** `panelId`: the section or column to show open (a column's title). */
  async editBoard(board: BoardCfg, panelId?: string): Promise<void> {
    if (this._isOpeningEditor) {
      return;
    }
    this._isOpeningEditor = true;
    try {
      const { DialogBoardEditComponent } =
        await import('./dialog-board-edit/dialog-board-edit.component');
      // The dialog itself takes focus: on its first control, the title's
      // pencil, it showed as pressed. A column's title asks for that column's
      // card, so there its `cdkFocusInitial` is focused (the default).
      this._matDialog.open(DialogBoardEditComponent, {
        restoreFocus: true,
        panelClass: 'fullscreen-xs-dialog',
        ...(panelId
          ? { data: { board, openPanelId: panelId } }
          : { data: { board }, autoFocus: 'dialog' }),
      });
    } finally {
      this._isOpeningEditor = false;
    }
  }

  duplicateBoard(board: BoardCfg): void {
    const id = nanoid();
    this._store.dispatch(
      BoardsActions.addBoard({
        // Spread, so every other field (`boardCols`, a newer client's) stays.
        board: {
          ...board,
          id,
          linkedProjectIds: [],
          panels: board.panels.map((panel) => ({
            ...panel,
            id: nanoid(),
            taskIds: [],
          })),
          // Default views are titled with translation keys.
          title: `${this._viewTitle(board.title)} (copy)`,
        },
      }),
    );
    this._openCreated(id);
  }

  /**
   * Opens the list of every open task, adding it the first time. Added on the
   * user's click like a view saved in the editor, so it syncs as one; a
   * built-in default would exist only on the devices that ship it.
   */
  openAllTasksList(): void {
    // the views page is behind the feature switch
    this._enableViews();
    const existing = this.boards().find(isAllTasksList);
    if (existing) {
      this._router.navigate(['/boards', existing.id]);
      return;
    }
    const board = createAllTasksList(
      this._translateService.instant(T.F.BOARDS.V.ALL_TASKS_TITLE),
    );
    this._store.dispatch(BoardsActions.addBoard({ board }));
    this._openCreated(board.id);
  }

  private _enableViews(): void {
    if (!this._globalConfigService.appFeatures()?.isBoardsEnabled) {
      this._globalConfigService.updateSection(
        'appFeatures',
        { isBoardsEnabled: true } as Partial<AppFeaturesConfig>,
        true,
      );
    }
  }

  /**
   * Opens a view that was just created, with a clear arrival: the page lets
   * it enter (`viewSwitch`), and a snack names it, since on phones the side
   * menu where its row appears is hidden.
   */
  private _openCreated(id: string): void {
    const title = this.boards().find((board) => board.id === id)?.title;
    this._arrivalId.set(id);
    this._router.navigate(['/boards', id]);
    if (title) {
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.F.BOARDS.V.VIEW_CREATED,
        // Default views are titled with translation keys.
        translateParams: { title: this._viewTitle(title) },
      });
    }
  }

  private _viewTitle(title: string): string {
    return translateViewTitle(title, (key) => this._translateService.instant(key));
  }

  /**
   * Shows a view as a list or as a board (the title bar's button): one
   * `updateBoard`, which keeps a board's column count for its way back.
   */
  setViewLayout(board: BoardCfg, layout: ViewLayout): void {
    const updates = getLayoutChanges(board, layout);
    if (Object.keys(updates).length) {
      this._store.dispatch(BoardsActions.updateBoard({ id: board.id, updates }));
    }
  }

  /** Toggles a project's quick link on one view with one persistent board update. */
  toggleProjectLink(boardId: string, projectId: string): void {
    const board = this.boards().find((item) => item.id === boardId);
    if (!board) {
      return;
    }

    const linkedProjectIds = board.linkedProjectIds ?? [];
    const nextLinkedProjectIds = linkedProjectIds.includes(projectId)
      ? linkedProjectIds.filter((id) => id !== projectId)
      : [...linkedProjectIds, projectId];

    this._store.dispatch(
      BoardsActions.updateBoard({
        id: boardId,
        updates: { linkedProjectIds: nextLinkedProjectIds },
      }),
    );
  }

  /** The view page leaves a deleted view by itself (it watches the board list). */
  removeBoard(board: BoardCfg): void {
    this._matDialog
      .open(DialogConfirmComponent, {
        restoreFocus: true,
        data: {
          cancelTxt: T.G.CANCEL,
          okTxt: T.G.DELETE,
          message: T.F.BOARDS.V.CONFIRM_DELETE,
        },
      })
      .afterClosed()
      .subscribe((isConfirm: boolean) => {
        if (isConfirm) {
          this._store.dispatch(BoardsActions.removeBoard({ id: board.id }));
        }
      });
  }
}

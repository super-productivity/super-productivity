import { inject, Injectable } from '@angular/core';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { selectIsOverlayShown } from '../focus-mode/store/focus-mode.selectors';
import type { SearchPanelComponent } from './search-panel/search-panel.component';

/** What the panel closed with: `true` when it navigated somewhere. */
export type SearchPanelResult = boolean | undefined;

/**
 * Opens global search as a panel over the current view, so the view behind
 * stays mounted. Every entry point ends here: the shortcut, and the `/search`
 * route that the side nav and the bottom nav link to.
 */
@Injectable({ providedIn: 'root' })
export class SearchPanelService {
  private _matDialog = inject(MatDialog);
  private _layoutService = inject(LayoutService);
  private _isFocusOverlayShown = inject(Store).selectSignal(selectIsOverlayShown);

  private _dialogRef?: MatDialogRef<SearchPanelComponent, SearchPanelResult>;
  private _isOpening = false;

  async open(): Promise<void> {
    if (this._dialogRef || this._isOpening || this._isFocusOverlayShown()) {
      return;
    }
    this._isOpening = true;
    // Read before the panel takes focus: closing without a pick gives it back.
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    try {
      // Loaded on first use, as the search page was.
      const { SearchPanelComponent } =
        await import('./search-panel/search-panel.component');
      const isXs = this._layoutService.isXs();
      const dialogRef = this._matDialog.open(SearchPanelComponent, {
        panelClass: 'fullscreen-xs-dialog',
        width: '680px',
        // Near the top, where the add-task bar opens (`--s6` plus its 20px
        // margin), so the list can grow downwards; full screen on phones.
        position: isXs ? undefined : { top: 'calc(var(--s8) + var(--s-half))' },
        // The input, not the first tabbable element: typing is the first step.
        autoFocus: '.search-panel-input',
        // Done by hand below: after a pick, focus belongs to the revealed task.
        restoreFocus: false,
      });
      this._dialogRef = dialogRef;
      dialogRef.afterClosed().subscribe((isNavigating) => {
        this._dialogRef = undefined;
        if (!isNavigating && previouslyFocused?.isConnected) {
          previouslyFocused.focus();
        }
      });
    } finally {
      this._isOpening = false;
    }
  }
}

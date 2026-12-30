import { inject, Injectable } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { firstValueFrom } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import type { WorkContextAppearanceData } from './work-context-appearance.component';

/** Opens the color and background picker: a dialog, or a bottom sheet on phones. */
@Injectable({ providedIn: 'root' })
export class WorkContextAppearanceService {
  private _matDialog = inject(MatDialog);
  private _bottomSheet = inject(MatBottomSheet);
  private _layoutService = inject(LayoutService);
  private _translateService = inject(TranslateService);

  /** Resolves once the picker is closed. */
  async open(data: WorkContextAppearanceData): Promise<void> {
    const { WorkContextAppearanceComponent } =
      await import('./work-context-appearance.component');

    const ariaLabel = this._translateService.instant(T.MH.APPEARANCE);
    // Transparent backdrop: the page behind is the live preview.
    if (this._layoutService.isXs()) {
      const ref = this._bottomSheet.open(WorkContextAppearanceComponent, {
        data,
        ariaLabel,
        autoFocus: 'dialog',
        backdropClass: 'cdk-overlay-transparent-backdrop',
      });
      await firstValueFrom(ref.afterDismissed());
      return;
    }
    const ref = this._matDialog.open(WorkContextAppearanceComponent, {
      data,
      ariaLabel,
      autoFocus: 'dialog',
      restoreFocus: true,
      backdropClass: 'cdk-overlay-transparent-backdrop',
      width: '360px',
      maxWidth: '95vw',
    });
    await firstValueFrom(ref.afterClosed());
  }
}

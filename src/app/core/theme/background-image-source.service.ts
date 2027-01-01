import { inject, Injectable, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { DialogUnsplashPickerComponent } from '../../ui/dialog-unsplash-picker/dialog-unsplash-picker.component';
import { UnsplashService } from '../unsplash/unsplash.service';
import { SnackService } from '../snack/snack.service';
import { T } from '../../t.const';
import { Log } from '../log';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../util/dialog-auto-focus';
import { saveDeviceImage } from './device-image-store';

/**
 * The ways to get a background photo — the computer's file dialog (Electron),
 * an upload kept on this device (web/mobile) or Unsplash. Each resolves to the
 * value to store in the theme, or null when the user cancelled or it failed
 * (failures show a snack).
 */
@Injectable({ providedIn: 'root' })
export class BackgroundImageSourceService {
  private _dialog = inject(MatDialog);
  private _unsplashService = inject(UnsplashService);
  private _snackService = inject(SnackService);

  // Guard against double-click while an import is in flight. A second click
  // would otherwise queue a second import that resolves after the first and
  // orphans all but the last one in the image store.
  readonly isPickerBusy = signal(false);

  isUnsplashAvailable(): boolean {
    return this._unsplashService.isAvailable();
  }

  /** Electron only: native file dialog + import into the main-owned cache. */
  async pickFromComputer(): Promise<string | null> {
    if (this.isPickerBusy()) {
      return null;
    }
    // Post-#8228: dialog + import are atomic in main. The renderer never
    // sees the absolute path and cannot trigger an import without a real
    // user-driven dialog interaction. Old cached images are not deleted here:
    // the surrounding form save can still be cancelled or fail.
    this.isPickerBusy.set(true);
    try {
      const result = await window.ea.imagePickAndImport();
      if (result instanceof Error) {
        // Validation failure (extension, size cap, etc.). User-cancel
        // returns null. See electron/local-file-sync.ts IMAGE_PICK_AND_IMPORT.
        this._showReadError();
        return null;
      }
      return result ? `image:${result.id}` : null;
    } finally {
      this.isPickerBusy.set(false);
    }
  }

  /** Web/mobile: keep the picked file on this device; see device-image-store. */
  async importFile(file: File): Promise<string | null> {
    if (this.isPickerBusy()) {
      return null;
    }
    this.isPickerBusy.set(true);
    try {
      return await saveDeviceImage(file);
    } catch (e) {
      Log.warn('Background image could not be imported', e);
      this._showReadError();
      return null;
    } finally {
      this.isPickerBusy.set(false);
    }
  }

  async pickFromUnsplash(): Promise<string | null> {
    if (!this.isUnsplashAvailable()) {
      Log.warn('Unsplash service is not available - no API key configured');
      return null;
    }
    const dialogRef = this._dialog.open(DialogUnsplashPickerComponent, {
      autoFocus: DIALOG_AUTO_FOCUS_TYPING,
      width: '900px',
      maxWidth: '95vw',
    });
    const result: string | { url: string } | null | undefined = await firstValueFrom(
      dialogRef.afterClosed(),
    );
    // Handle both string (legacy) and object (new) return formats
    const url = typeof result === 'string' ? result : result?.url;
    // TODO: Store attribution data if needed for compliance display
    return url || null;
  }

  private _showReadError(): void {
    this._snackService.open({
      msg: T.F.PROJECT.FORM_THEME.S_BACKGROUND_IMAGE_READ_ERROR,
      type: 'ERROR',
    });
  }
}

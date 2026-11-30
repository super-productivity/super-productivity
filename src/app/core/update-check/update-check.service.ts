import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { environment } from '../../../environments/environment';
import { T } from '../../t.const';
import { BannerService } from '../banner/banner.service';
import { BannerId } from '../banner/banner.model';
import { SnackService } from '../snack/snack.service';
import { LS } from '../persistence/storage-keys.const';
import {
  DesktopUpdateState,
  EMPTY_DESKTOP_UPDATE_STATE,
} from '../../../../electron/shared-with-frontend/desktop-update.model';
import { isUpdateCheckPossible } from './is-update-check-possible.util';

const DOWNLOAD_PAGE_URL = 'https://super-productivity.com/download/';

/** UI facade only: main owns all desktop scheduling, consent and release requests. */
@Injectable({ providedIn: 'root' })
export class UpdateCheckService {
  private readonly _bannerService = inject(BannerService);
  private readonly _snackService = inject(SnackService);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _isElectron = inject(IS_ELECTRON_TOKEN);
  private readonly _state = signal<DesktopUpdateState>(EMPTY_DESKTOP_UPDATE_STATE);
  readonly state = this._state.asReadonly();
  readonly canCheck = computed(
    () => this._isElectron && isUpdateCheckPossible(this.state()),
  );
  private _initialization: Promise<void> | undefined;
  private _lastResultId = 0;

  init(): void {
    this._initialization ??= this._initialize();
  }

  private async _initialize(): Promise<void> {
    if (
      !this._isElectron ||
      !window.ea?.getDesktopUpdateState ||
      !window.ea?.onDesktopUpdateState
    )
      return;
    try {
      // Subscribe first; a delayed snapshot must not overwrite a newer event.
      const unsubscribe = window.ea.onDesktopUpdateState((state) =>
        this._acceptState(state),
      );
      this._destroyRef.onDestroy(unsubscribe);
      const state = await window.ea.getDesktopUpdateState();
      if (!this._destroyRef.destroyed) this._acceptState(state);
    } catch {
      // No renderer HTTP fallback: unavailable main ownership must fail closed.
    }
  }

  async setAutomaticChecks(isEnabled: boolean): Promise<void> {
    this.init();
    await this._initialization;
    if (!this.canCheck() || !window.ea?.setDesktopAutomaticUpdates)
      throw new Error('UPDATES_UNAVAILABLE');
    this._acceptState(await window.ea.setDesktopAutomaticUpdates(isEnabled));
  }

  async checkForUpdate({ isUserTriggered = false } = {}): Promise<void> {
    // Startup invokes init(); background work is exclusively main-owned.
    if (!isUserTriggered) return;
    this.init();
    await this._initialization;
    if (!this.canCheck() || !window.ea?.checkDesktopUpdates) {
      this._snackService.open({ type: 'CUSTOM', msg: T.APP.UPDATE_CHECK.UNAVAILABLE });
      return;
    }
    try {
      this._acceptState(await window.ea.checkDesktopUpdates());
    } catch {
      this._snackService.open({ type: 'ERROR', msg: T.APP.UPDATE_CHECK.ERROR });
    }
  }

  private _acceptState(state: DesktopUpdateState): void {
    if (this._destroyRef.destroyed || state.revision <= this.state().revision) return;
    this._state.set(state);
    if (state.resultId <= this._lastResultId) return;
    this._lastResultId = state.resultId;
    if (state.status === 'available' && state.version && this.canCheck()) {
      if (
        !state.isUserTriggered &&
        localStorage.getItem(LS.UPDATE_CHECK_DISMISSED_VERSION) === state.version
      )
        return;
      this._showUpdateBanner(state);
    } else if (state.status === 'upToDate' && state.isUserTriggered) {
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.APP.UPDATE_CHECK.UP_TO_DATE,
        translateParams: { version: environment.version },
      });
    } else if (state.status === 'error' && state.isUserTriggered) {
      this._snackService.open({ type: 'ERROR', msg: T.APP.UPDATE_CHECK.ERROR });
    }
  }

  private _showUpdateBanner(state: DesktopUpdateState): void {
    const versionTag = state.version!;
    const isPackageManaged = state.capability === 'package-manager';
    this._bannerService.open({
      id: BannerId.UpdateAvailable,
      msg: T.APP.B_UPDATE_AVAILABLE.MSG,
      translateParams: { version: versionTag },
      ico: 'file_download',
      isHideDismissBtn: true,
      action: {
        label: isPackageManaged
          ? T.APP.UPDATE_CHECK.PACKAGE_MANAGER_ACTION
          : T.APP.B_UPDATE_AVAILABLE.DOWNLOAD,
        fn: () => {
          this._rememberVersion(versionTag);
          if (isPackageManaged) {
            this._snackService.open({
              type: 'CUSTOM',
              msg: T.APP.UPDATE_CHECK.PACKAGE_MANAGER,
            });
          } else {
            window.ea.openExternalUrl(DOWNLOAD_PAGE_URL);
          }
        },
      },
      action2: { label: T.G.DISMISS, fn: () => this._rememberVersion(versionTag) },
    });
  }

  private _rememberVersion(versionTag: string): void {
    localStorage.setItem(LS.UPDATE_CHECK_DISMISSED_VERSION, versionTag);
  }
}

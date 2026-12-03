import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  Injector,
  signal,
} from '@angular/core';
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
import { DesktopUpdateShutdownService } from './desktop-update-shutdown.service';
import { DesktopUpdateBridgeService } from './desktop-update-bridge.service';

const DOWNLOAD_PAGE_URL = 'https://super-productivity.com/download/';

/** UI facade only: main owns all desktop scheduling, consent and release requests. */
@Injectable({ providedIn: 'root' })
export class UpdateCheckService {
  private readonly _bannerService = inject(BannerService);
  private readonly _snackService = inject(SnackService);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _injector = inject(Injector);
  private readonly _bridge = inject(DesktopUpdateBridgeService);
  private readonly _isElectron = inject(IS_ELECTRON_TOKEN);
  private readonly _state = signal<DesktopUpdateState>(EMPTY_DESKTOP_UPDATE_STATE);
  readonly state = this._state.asReadonly();
  readonly canCheck = computed(
    () => this._isElectron && isUpdateCheckPossible(this.state()),
  );
  private _initialization: Promise<void> | undefined;
  private _shutdown: DesktopUpdateShutdownService | undefined;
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
    this._bridge.initialize();
    if (!this._bridge.isAvailable()) return;
    try {
      this._shutdown = this._injector.get(DesktopUpdateShutdownService);
      this._shutdown.init();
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
    if (!this.canCheck() || !this._bridge.isAvailable())
      throw new Error('UPDATES_UNAVAILABLE');
    this._acceptState(
      await this._bridge.setDesktopAutomaticUpdates(
        isEnabled,
        ...(this.state().capability === 'self-install'
          ? ['checks-and-downloads' as const]
          : []),
      ),
    );
  }

  async checkForUpdate({ isUserTriggered = false } = {}): Promise<void> {
    // Startup invokes init(); background work is exclusively main-owned.
    if (!isUserTriggered) return;
    this.init();
    await this._initialization;
    if (!this.canCheck() || !this._bridge.isAvailable()) {
      this._snackService.open({ type: 'CUSTOM', msg: T.APP.UPDATE_CHECK.UNAVAILABLE });
      return;
    }
    try {
      this._acceptState(await this._bridge.checkDesktopUpdates());
    } catch {
      this._snackService.open({ type: 'ERROR', msg: T.APP.UPDATE_CHECK.ERROR });
    }
  }

  async download(): Promise<void> {
    try {
      this._acceptState(await this._bridge.downloadDesktopUpdate());
    } catch {
      this._snackService.open({ type: 'ERROR', msg: T.APP.UPDATE_CHECK.DOWNLOAD_ERROR });
    }
  }

  async install(): Promise<void> {
    try {
      this._acceptState(await this._bridge.installDesktopUpdate());
      // Canceling the native confirmation leaves the downloaded update ready.
      if (this.state().status === 'ready') this._showUpdateBanner(this.state());
    } catch {
      this._snackService.open({ type: 'ERROR', msg: T.APP.UPDATE_CHECK.INSTALL_ERROR });
    }
  }

  async cancel(): Promise<void> {
    try {
      this._acceptState(await this._bridge.cancelDesktopUpdate());
    } catch {
      this._snackService.open({ type: 'ERROR', msg: T.APP.UPDATE_CHECK.INSTALL_ERROR });
    }
  }

  private _acceptState(state: DesktopUpdateState): void {
    if (this._destroyRef.destroyed || state.revision <= this.state().revision) return;
    const previous = this.state();
    this._state.set(state);
    if (state.status !== 'preparingInstall') this._shutdown?.cancelPreparation();
    if (
      ['downloading', 'preparingInstall'].includes(state.status) &&
      previous.status !== state.status
    ) {
      this._bannerService.open({
        id: BannerId.UpdateAvailable,
        msg:
          state.status === 'downloading'
            ? T.APP.UPDATE_CHECK.DOWNLOADING
            : T.APP.UPDATE_CHECK.PREPARING,
        ico: 'file_download',
        isHideDismissBtn: true,
        action: {
          label: T.G.CANCEL,
          fn: () => {
            void this.cancel();
          },
        },
      });
    }
    if (
      ['upToDate', 'nativeHandoffPending', 'nativeHandoffUncertain'].includes(
        state.status,
      ) ||
      (state.status === 'error' &&
        !state.isUserTriggered &&
        previous.status === 'downloading')
    )
      this._bannerService.dismiss(BannerId.UpdateAvailable);
    if (state.resultId <= this._lastResultId) return;
    this._lastResultId = state.resultId;
    if (
      ['available', 'ready'].includes(state.status) &&
      state.version &&
      this.canCheck()
    ) {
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
      this._snackService.open({
        type: 'ERROR',
        msg: state.version ? T.APP.UPDATE_CHECK.DOWNLOAD_ERROR : T.APP.UPDATE_CHECK.ERROR,
      });
      if (state.version)
        this._showUpdateBanner({ ...state, capability: 'manual-download' });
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
        label:
          state.status === 'ready'
            ? T.APP.UPDATE_CHECK.RESTART
            : isPackageManaged
              ? T.APP.UPDATE_CHECK.PACKAGE_MANAGER_ACTION
              : T.APP.B_UPDATE_AVAILABLE.DOWNLOAD,
        fn: () => {
          if (state.capability === 'self-install') {
            if (state.status === 'ready') void this.install();
            else void this.download();
            return;
          }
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

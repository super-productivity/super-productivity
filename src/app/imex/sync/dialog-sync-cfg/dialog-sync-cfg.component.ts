import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  MatDialog,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import {
  SYNC_FORM,
  SyncCollapsibleProps,
} from '../../../features/config/form-cfgs/sync-form.const';
import { AbstractControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { FormlyFieldConfig, FormlyModule } from '@ngx-formly/core';
import { SyncConfig } from '../../../features/config/global-config.model';
import {
  OAUTH_SYNC_PROVIDERS,
  SyncProviderId,
} from '../../../op-log/sync-providers/provider.const';
import { PROP_MAP_TO_FORM, SyncConfigService } from '../sync-config.service';
import { SyncWrapperService } from '../sync-wrapper.service';
import { firstValueFrom } from 'rxjs';
import { first } from 'rxjs/operators';
import { toSyncProviderId } from '../../../op-log/sync-exports';
import { isFileBasedProviderId } from '../../../op-log/sync/operation-sync.util';
import { SyncLog } from '../../../core/log';
import { SyncProviderManager } from '../../../op-log/sync-providers/provider-manager.service';
import { isSyncTargetChanged } from '../../../op-log/sync-providers/sync-target-identity.util';

import { GlobalConfigService } from '../../../features/config/global-config.service';
import { isOnline } from '../../../util/is-online';
import { SnackService } from '../../../core/snack/snack.service';
import { SyncLocalStateService } from '../../../op-log/sync/sync-local-state.service';
import { DialogRestorePointComponent } from '../dialog-restore-point/dialog-restore-point.component';
import { DialogSyncDevicesComponent } from '../dialog-sync-devices/dialog-sync-devices.component';
import {
  NextcloudProvider,
  type NextcloudPrivateCfg,
  type WebdavPrivateCfg,
} from '@sp/sync-providers/webdav';
import { testWebdavConnection } from '../../../op-log/sync-providers/file-based/webdav/test-webdav-connection';
import { CertTrustService } from '../../../features/issue/cert-trust.service';
import { discoverNextcloudUserId } from '../../../op-log/sync-providers/file-based/webdav/discover-nextcloud-user-id';
import type { OneDrivePrivateCfg } from '../../../op-log/sync-providers/file-based/onedrive/onedrive.model';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../../util/dialog-auto-focus';

// `testWebdavConnection` reports a 404 (auth ok, wrong DAV path) via this
// HTTP status; the package-side `WebDavHttpStatus` enum is not exported to
// the app, so the discriminator value is named locally instead of inlined.
const HTTP_NOT_FOUND = 404;

type SyncFormModel = SyncConfig & {
  _isInitialSetup?: boolean;
  _activeProviderId?: SyncProviderId | null;
};

/** Settings shared by the file providers; SuperSync's form doesn't show them. */
const SHARED_KEYS = [
  'syncInterval',
  'isManualSyncOnly',
  'isCompressionEnabled',
  'isUseSplitSyncFiles',
] as const satisfies readonly (keyof SyncConfig)[];
type SharedSettings = Pick<SyncConfig, (typeof SHARED_KEYS)[number]>;

@Component({
  selector: 'dialog-sync-cfg',
  templateUrl: './dialog-sync-cfg.component.html',
  styleUrls: ['./dialog-sync-cfg.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    MatIcon,
    TranslatePipe,
    ReactiveFormsModule,
    FormlyModule,
  ],
})
export class DialogSyncCfgComponent implements AfterViewInit {
  syncConfigService = inject(SyncConfigService);
  syncWrapperService = inject(SyncWrapperService);
  private _providerManager = inject(SyncProviderManager);
  private _globalConfigService = inject(GlobalConfigService);
  private _matDialog = inject(MatDialog);
  private _snackService = inject(SnackService);
  private _syncLocalStateService = inject(SyncLocalStateService);

  private _destroyRef = inject(DestroyRef);
  private _cdr = inject(ChangeDetectorRef);
  private _certTrustService = inject(CertTrustService);

  T = T;
  isWasEnabled = signal(false);
  // Single source of truth — buttons appear/disappear automatically when
  // edit mode flips, no manual fields.set() required.
  fields = computed<FormlyFieldConfig[]>(() => {
    const includeEnabledToggle = this.isWasEnabled();
    return SYNC_FORM.items!.filter(
      (f) => includeEnabledToggle || f.key !== 'isEnabled',
    ).map((item) => this._injectProviderHelpers(item));
  });
  form = new FormGroup({});

  /**
   * Adds helpers into the formly field tree:
   * - Test Connection button inside WebDAV/Nextcloud sections.
   * - Re-authenticate, Force Overwrite (and Restore for SuperSync) inside the
   *   active "Advanced" collapsible (edit mode only — first-time setup gets no
   *   action buttons since there is no saved config to act on).
   *
   * Each provider has exactly one Advanced collapsible:
   * - non-SuperSync: top-level (compression, interval, manual-only) + actions
   * - SuperSync: nested inside the SuperSync provider section (server URL) + actions
   */
  private _injectProviderHelpers(item: FormlyFieldConfig): FormlyFieldConfig {
    if (item.key === 'webDav' && item.fieldGroup) {
      return {
        ...item,
        fieldGroup: [...item.fieldGroup, this._webDavTestConnectionBtn()],
      };
    }
    if (item.key === 'nextcloud' && item.fieldGroup) {
      return {
        ...item,
        fieldGroup: [
          ...item.fieldGroup,
          this._nextcloudDetectUserIdBtn(),
          this._nextcloudTestConnectionBtn(),
        ],
      };
    }
    if (
      item.type === 'collapsible' &&
      (item.props as SyncCollapsibleProps | undefined)?.syncRole === 'advanced' &&
      this.isWasEnabled()
    ) {
      return {
        ...item,
        fieldGroup: [
          ...(item.fieldGroup ?? []),
          this._reauthBtn(),
          this._forceOverwriteBtn(),
        ],
      };
    }
    if (item.key === 'superSync' && item.fieldGroup && this.isWasEnabled()) {
      return {
        ...item,
        fieldGroup: item.fieldGroup.map((child) =>
          child.type === 'collapsible' &&
          (child.props as SyncCollapsibleProps | undefined)?.syncRole === 'advanced'
            ? {
                ...child,
                fieldGroup: [
                  ...(child.fieldGroup ?? []),
                  this._forceOverwriteBtn(),
                  this._restoreBtn(),
                  this._devicesBtn(),
                ],
              }
            : child,
        ),
      };
    }
    return item;
  }

  /**
   * Single helper for every action button rendered inside the form. All
   * buttons in the dialog use the stroked style; the caller may add a
   * warn `btnType`, a custom className, or a `hideExpression` for
   * conditional visibility.
   */
  private _actionBtn(opts: {
    text: string;
    onClick: (model: unknown) => void | Promise<void>;
    className?: string;
    btnType?: 'warn';
    hideExpression?: FormlyFieldConfig['hideExpression'];
  }): FormlyFieldConfig {
    return {
      type: 'btn',
      className: opts.className ?? 'mt2 block',
      hideExpression: opts.hideExpression,
      templateOptions: {
        text: opts.text,
        btnStyle: 'stroked',
        btnType: opts.btnType,
        required: false,
        onClick: (_field: unknown, _form: unknown, model: unknown) => opts.onClick(model),
      },
    };
  }

  private _webDavTestConnectionBtn(): FormlyFieldConfig {
    return this._actionBtn({
      text: T.F.SYNC.FORM.WEB_DAV.L_TEST_CONNECTION,
      className: 'mt3 block',
      onClick: (model) => this._testWebDavConnection(model as WebdavPrivateCfg),
    });
  }

  private _nextcloudTestConnectionBtn(): FormlyFieldConfig {
    return this._actionBtn({
      text: T.F.SYNC.FORM.WEB_DAV.L_TEST_CONNECTION,
      className: 'mt3 block',
      onClick: (model) => this._testNextcloudConnection(model as NextcloudPrivateCfg),
    });
  }

  private _nextcloudDetectUserIdBtn(): FormlyFieldConfig {
    return this._actionBtn({
      text: T.F.SYNC.FORM.NEXTCLOUD.L_DETECT_USER_ID,
      className: 'mt3 block',
      onClick: (model) => this._detectNextcloudUserId(model as NextcloudPrivateCfg),
    });
  }

  private _forceOverwriteBtn(): FormlyFieldConfig {
    return this._actionBtn({
      text: T.F.SYNC.S.BTN_FORCE_OVERWRITE,
      btnType: 'warn',
      onClick: () => this.forceOverwrite(),
    });
  }

  private _restoreBtn(): FormlyFieldConfig {
    return this._actionBtn({
      text: T.F.SYNC.BTN_RESTORE_FROM_HISTORY,
      onClick: () => this.restoreFromHistory(),
    });
  }

  private _devicesBtn(): FormlyFieldConfig {
    return this._actionBtn({
      text: T.F.SYNC.BTN_SHOW_DEVICES,
      onClick: () => this.showDevices(),
    });
  }

  // Re-auth is OAuth-only. Gating via OAUTH_SYNC_PROVIDERS keeps this UI
  // in lockstep with the provider-side definition without an async probe.
  private _reauthBtn(): FormlyFieldConfig {
    return this._actionBtn({
      text: T.F.SYNC.FORM.BTN_REAUTHENTICATE,
      onClick: () => this.reauth(),
      hideExpression: (m, v, field) => {
        const id = field?.parent?.parent?.model?.syncProvider as
          | SyncProviderId
          | undefined;
        return !id || !OAUTH_SYNC_PROVIDERS.has(id);
      },
    });
  }

  private async _testNextcloudConnection(cfg: NextcloudPrivateCfg): Promise<void> {
    if (
      !cfg?.serverUrl?.trim() ||
      !cfg?.userName?.trim() ||
      !cfg?.password ||
      !cfg?.syncFolderPath?.trim()
    ) {
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SYNC.FORM.WEB_DAV.S_FILL_ALL_FIELDS,
      });
      return;
    }
    await this._testWebDavConnection(
      {
        ...cfg,
        baseUrl: NextcloudProvider.buildBaseUrl(cfg),
        userName: NextcloudProvider.getAuthUserName(cfg),
      } as WebdavPrivateCfg,
      // A 404 on the Nextcloud base root means auth succeeded but the DAV
      // path /remote.php/dav/files/<userName>/ doesn't exist — i.e. the
      // "Username" field holds an email/display name instead of the
      // account's user ID. Surface that instead of the cryptic bare-host
      // message users misread as a stripped URL (issue #7617).
      T.F.SYNC.FORM.NEXTCLOUD.S_TEST_FAIL_USER_NOT_FOUND,
    );
  }

  /**
   * Ask the Nextcloud server for the account's canonical user ID and write it
   * into the "Username" field, so users don't have to hunt for it by hand
   * (issue #7617). Authenticates with the login name / email (or whatever is
   * in "Username") + app password; a 401 cleanly reports bad credentials.
   */
  private async _detectNextcloudUserId(cfg: NextcloudPrivateCfg): Promise<void> {
    const login = cfg?.loginName?.trim() || cfg?.userName?.trim();
    if (!cfg?.serverUrl?.trim() || !login || !cfg?.password) {
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SYNC.FORM.NEXTCLOUD.S_DETECT_USER_ID_NEED_LOGIN,
      });
      return;
    }
    await this._certTrustService.setPendingConfig(this, cfg);
    this._applyDetectedUserIdResult(await discoverNextcloudUserId(cfg));
  }

  /**
   * Apply a `discoverNextcloudUserId` result: on success fill the "Username"
   * field with the detected user ID and confirm; otherwise surface the
   * readable failure. Split from the network call so it is unit-testable
   * without a live server (mirrors `_reportWebdavTestResult`).
   */
  private _applyDetectedUserIdResult(result: {
    success: boolean;
    userId?: string;
    error?: string;
  }): void {
    if (result.success && result.userId) {
      // formly builds the form dynamically, so the controls are untyped here.
      const userNameCtrl = this.form.get('nextcloud.userName') as AbstractControl | null;
      const loginNameCtrl = this.form.get(
        'nextcloud.loginName',
      ) as AbstractControl | null;
      // Preserve the credential that just authenticated: if "Login name" is
      // empty and the user typed their login (e.g. email) into "Username",
      // keep it as the login name before overwriting Username with the user
      // ID — otherwise the next sync would auth as the ID, which some servers
      // reject (turning a wrong-path 404 into an auth 401). See issue #7617.
      const priorUserName = ((userNameCtrl?.value as string) ?? '').trim();
      if (
        !((loginNameCtrl?.value as string) ?? '').trim() &&
        priorUserName &&
        priorUserName !== result.userId
      ) {
        loginNameCtrl?.setValue(priorUserName);
      }
      userNameCtrl?.setValue(result.userId);
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.F.SYNC.FORM.NEXTCLOUD.S_DETECT_USER_ID_SUCCESS,
        translateParams: { userId: result.userId },
      });
    } else {
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SYNC.FORM.NEXTCLOUD.S_DETECT_USER_ID_FAIL,
        translateParams: { error: result.error || 'Unknown error' },
      });
    }
  }

  private async _testWebDavConnection(
    webDavCfg: WebdavPrivateCfg,
    notFoundMsg?: string,
  ): Promise<void> {
    if (
      !webDavCfg?.baseUrl ||
      !webDavCfg?.userName ||
      !webDavCfg?.password ||
      !webDavCfg?.syncFolderPath
    ) {
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SYNC.FORM.WEB_DAV.S_FILL_ALL_FIELDS,
      });
      return;
    }

    try {
      // A self-signed host must be testable before the config is saved (#11097)
      await this._certTrustService.setPendingConfig(this, webDavCfg);
      const result = await testWebdavConnection(webDavCfg);
      this._reportWebdavTestResult(result, notFoundMsg);
    } catch (e) {
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SYNC.FORM.WEB_DAV.S_TEST_FAIL,
        translateParams: {
          error: e instanceof Error ? e.message : 'Unexpected error',
          url: (webDavCfg.baseUrl as string) || 'N/A',
        },
      });
    }
  }

  /**
   * Open the success/failure snack for a connection-test result. When
   * `notFoundMsg` is given (Nextcloud) and the failure is a 404, show that
   * provider-specific hint instead of the generic message — a base-root 404
   * means auth worked but the DAV user-id path is wrong (issue #7617).
   */
  private _reportWebdavTestResult(
    result: { success: boolean; error?: string; fullUrl: string; errorCode?: number },
    notFoundMsg?: string,
  ): void {
    if (result.success) {
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.F.SYNC.FORM.WEB_DAV.S_TEST_SUCCESS,
        translateParams: { url: result.fullUrl },
      });
    } else if (notFoundMsg && result.errorCode === HTTP_NOT_FOUND) {
      this._snackService.open({
        type: 'ERROR',
        msg: notFoundMsg,
        translateParams: { url: result.fullUrl },
      });
    } else {
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SYNC.FORM.WEB_DAV.S_TEST_FAIL,
        translateParams: {
          error: result.error || 'Unknown error',
          url: result.fullUrl,
        },
      });
    }
  }
  // Form-only flags are checked by sync-form.const.ts hideExpressions.
  // Encryption actions must target only the active, persisted provider.
  _tmpUpdatedCfg: SyncFormModel = {
    isEnabled: true,
    syncProvider: SyncProviderId.SuperSync,
    syncInterval: 300000,
    encryptKey: '',
    isEncryptionEnabled: false,
    localFileSync: {},
    webDav: {},
    nextcloud: {},
    superSync: {},
    _isInitialSetup: true,
    _activeProviderId: null,
  };

  private _matDialogRef = inject<MatDialogRef<DialogSyncCfgComponent>>(MatDialogRef);
  private _initialProviderId: SyncProviderId | null = null;
  private _providerConfigLoad: Promise<void> = Promise.resolve();
  private _providerConfigLoadId = 0;
  private _selectedProviderWasConfigured = false;
  /** Provider whose stored settings the form currently shows. */
  private _loadedProviderId: SyncProviderId | null = null;
  // What the form held when a provider was switched away from, unsaved edits
  // included. Formly wipes some fields on hide, so its model can't restore them.
  private _sectionDrafts = new Map<SyncProviderId, unknown>();
  private _sharedDraft: Partial<SharedSettings> = {};

  constructor() {
    // A pending LocalFile folder pick must never outlive this settings
    // session (#9075). save() commits it (clearing the main-side slot), so
    // every other exit — Cancel, Escape, backdrop click, navigation — lands
    // here with the slot still set and discards it. Runs after a save too,
    // where it is a no-op.
    this._destroyRef.onDestroy(() => this._discardPendingLocalFileDir());
    // A load that is still running must not render into the destroyed view.
    this._destroyRef.onDestroy(() => this._providerConfigLoadId++);
    // Hosts trusted for testing an unsaved config (#11097) end with the dialog.
    this._destroyRef.onDestroy(
      () => void this._certTrustService.setPendingConfig(this, null),
    );
    this.syncConfigService.syncSettingsForm$
      .pipe(first(), takeUntilDestroyed(this._destroyRef))
      .subscribe((v) => {
        this._initialProviderId = toSyncProviderId(v.syncProvider);
        this._selectedProviderWasConfigured = v.isEnabled;
        // While sync is off, `v` can hold defaults instead of stored settings.
        this._loadedProviderId = v.isEnabled ? this._initialProviderId : null;
        if (v.isEnabled) {
          this.isWasEnabled.set(true);
        }
        // First-time setup ⇔ sync was previously disabled. Encryption-warning
        // hideExpressions in sync-form.const.ts read this flag to suppress
        // the post-save SuperSync encryption prompt during initial setup.
        Object.assign(this._tmpUpdatedCfg, {
          ...v,
          isEnabled: true,
          _isInitialSetup: !v.isEnabled,
          _activeProviderId: this._initialProviderId,
        });
      });
  }

  ngAfterViewInit(): void {
    // Setup provider change listener after the form is initialized by Formly
    // Using setTimeout to ensure the form control exists
    setTimeout(() => {
      const syncProviderControl = this.form.get('syncProvider');
      if (!syncProviderControl) {
        SyncLog.warn('syncProvider form control not found');
        return;
      }

      // Listen for provider changes and reload provider-specific configuration
      syncProviderControl.valueChanges
        .pipe(takeUntilDestroyed(this._destroyRef))
        .subscribe((newProvider: SyncProviderId | null) => {
          if (!newProvider) {
            return;
          }

          // Get the current configuration for this provider
          const providerId = toSyncProviderId(newProvider);
          if (!providerId) {
            return;
          }

          this._providerConfigLoad = this._loadProviderConfig(providerId);
        });
    }, 0);
  }

  private async _loadProviderConfig(providerId: SyncProviderId): Promise<void> {
    const loadId = ++this._providerConfigLoadId;
    this._selectedProviderWasConfigured = false;
    this._keepDraftBeforeSwitch(providerId);

    // Clear provider-owned encryption synchronously. Save waits for this load,
    // but the immediate reset also prevents the previous provider's key from
    // remaining in the Formly model while the new private config is loading.
    Object.assign(this._tmpUpdatedCfg, { encryptKey: '', isEncryptionEnabled: false });

    const provider = await this._providerManager.getProviderById(providerId);
    const privateCfg = provider ? await provider.privateCfg.load() : null;
    const globalCfg = await firstValueFrom(this._globalConfigService.sync$);

    // A later provider selection owns the form now. Never let an older async
    // load restore stale credentials or encryption state.
    if (loadId !== this._providerConfigLoadId) {
      return;
    }

    this._selectedProviderWasConfigured = privateCfg !== null;
    const encryptionCfg = privateCfg as {
      encryptKey?: string;
      isEncryptionEnabled?: boolean;
    } | null;
    const encryptKey = encryptionCfg?.encryptKey ?? '';
    // A new reference, rendered right away: Formly ignores in-place changes
    // (`extras.immutable`), and save() reads the values back from the form.
    this._tmpUpdatedCfg = {
      ...this._tmpUpdatedCfg,
      ...this._getSharedSettings(providerId, globalCfg),
      ...this._getProviderSection(providerId, privateCfg),
      syncProvider: providerId,
      encryptKey,
      isEncryptionEnabled:
        providerId === SyncProviderId.SuperSync
          ? (encryptionCfg?.isEncryptionEnabled ?? false)
          : (encryptionCfg?.isEncryptionEnabled ?? !!encryptKey),
    };
    this._loadedProviderId = providerId;
    this._renderKeepingFocus();
  }

  /**
   * Called for both the Formly model change and the provider control change,
   * whichever comes first: only then are the previous values still untouched.
   */
  private _keepDraftBeforeSwitch(nextProviderId: SyncProviderId | null): void {
    const cfg = this._tmpUpdatedCfg;
    const prevProviderId = toSyncProviderId(cfg.syncProvider);
    if (prevProviderId === nextProviderId) {
      return;
    }
    // Without a finished load the section holds defaults, not a draft.
    if (prevProviderId && prevProviderId === this._loadedProviderId) {
      const prop = PROP_MAP_TO_FORM[prevProviderId];
      if (prop) {
        this._sectionDrafts.set(prevProviderId, cfg[prop]);
      }
      if (prevProviderId !== SyncProviderId.SuperSync) {
        this._sharedDraft = Object.fromEntries(SHARED_KEYS.map((key) => [key, cfg[key]]));
      }
    }
    this._loadedProviderId = null;
    Object.assign(cfg, { syncProvider: nextProviderId });
  }

  private _getProviderSection(
    providerId: SyncProviderId,
    privateCfg: unknown,
  ): Partial<SyncConfig> {
    const prop = PROP_MAP_TO_FORM[providerId];
    const section = this._sectionDrafts.get(providerId) ?? privateCfg;
    if (!prop || !section) {
      return {};
    }
    // Keep what was typed while the settings were still loading.
    const group = this.form.get(prop) as FormGroup<
      Record<string, AbstractControl>
    > | null;
    const typed = Object.entries(group?.controls ?? {})
      .filter(([, control]) => control.dirty)
      .map(([key, control]) => [key, control.value]);
    return { [prop]: { ...section, ...Object.fromEntries(typed) } };
  }

  private _getSharedSettings(
    providerId: SyncProviderId,
    stored: SyncConfig,
  ): SharedSettings {
    // SuperSync hides these, so an unsaved edit must not be saved with it.
    const draft: Partial<SharedSettings> =
      providerId === SyncProviderId.SuperSync ? {} : this._sharedDraft;
    return Object.fromEntries(
      SHARED_KEYS.map((key) => {
        // Edited while the settings were still loading.
        const control = this.form.get(key);
        const typed = control?.dirty ? control.value : undefined;
        // ?? not || so explicit `false` is honoured
        return [key, typed ?? draft[key] ?? stored[key]];
      }),
    ) as SharedSettings;
  }

  /** The new model makes Formly recreate its inputs, which drops the focus. */
  private _renderKeepingFocus(): void {
    const before = document.activeElement;
    const selection =
      before instanceof HTMLInputElement
        ? ([before.selectionStart, before.selectionEnd] as const)
        : null;
    this._cdr.detectChanges();
    if (!before?.id || before.isConnected) {
      return;
    }
    const after = document.getElementById(before.id);
    after?.focus();
    // null for input types without a text caret, e.g. checkboxes
    if (after instanceof HTMLInputElement && selection && selection[0] !== null) {
      after.setSelectionRange(...selection);
    }
  }

  private async _waitForCurrentProviderConfig(): Promise<void> {
    let pendingLoad: Promise<void>;
    do {
      pendingLoad = this._providerConfigLoad;
      await pendingLoad;
    } while (pendingLoad !== this._providerConfigLoad);
  }

  close(): void {
    this._matDialogRef.close();
  }

  private async _persistOneDriveFormCfgBeforeAuth(
    providerId: SyncProviderId,
  ): Promise<void> {
    if (providerId !== SyncProviderId.OneDrive) {
      return;
    }
    const oneDriveProvider = await this._providerManager.getProviderById(providerId);
    if (oneDriveProvider) {
      const existingCfg = (await oneDriveProvider.privateCfg.load()) as
        | OneDrivePrivateCfg
        | null
        | undefined;
      const formOneDriveCfg = this._tmpUpdatedCfg.oneDrive || {};

      // An empty Tenant ID means the documented default, as in the provider.
      const tenantId = (formOneDriveCfg.tenantId ?? existingCfg?.tenantId) || 'common';

      // If useCustomApp / clientId / tenantId changed, existing tokens are
      // bound to the old identity — clear them to force a fresh OAuth flow.
      let identityChanged = !existingCfg;
      if (existingCfg && !identityChanged) {
        const formClientId = formOneDriveCfg.clientId ?? existingCfg.clientId;
        const formUseCustomApp = formOneDriveCfg.useCustomApp ?? existingCfg.useCustomApp;

        identityChanged =
          formUseCustomApp !== existingCfg.useCustomApp ||
          formClientId !== existingCfg.clientId ||
          tenantId !== (existingCfg.tenantId || 'common');
      }

      // Build the merged cfg explicitly so TS structurally validates the
      // result against OneDrivePrivateCfg, and so form-side `null` values
      // get coerced to `undefined` (the storage type doesn't accept null).
      // NOTE: any new field added to OneDrivePrivateCfg must be added here
      // — the explicit literal will not silently pick it up via spread.
      const clientId = formOneDriveCfg.clientId ?? existingCfg?.clientId;
      if (!clientId) {
        // Form validators normally prevent this; surface a snack instead of
        // a silent no-op save if we ever reach it.
        SyncLog.err('OneDrive cfg save: missing required clientId');
        this._snackService.open({
          type: 'ERROR',
          msg: T.F.SYNC.S.INCOMPLETE_CFG,
        });
        return;
      }
      const mergedCfg: OneDrivePrivateCfg = {
        encryptKey: existingCfg?.encryptKey,
        useCustomApp: formOneDriveCfg.useCustomApp ?? existingCfg?.useCustomApp,
        clientId,
        tenantId,
        syncFolderPath: formOneDriveCfg.syncFolderPath ?? existingCfg?.syncFolderPath,
        accessToken: identityChanged ? '' : existingCfg?.accessToken,
        refreshToken: identityChanged ? '' : existingCfg?.refreshToken,
        tokenExpiresAt: identityChanged ? 0 : existingCfg?.tokenExpiresAt,
        accountId: identityChanged ? undefined : existingCfg?.accountId,
      };
      await oneDriveProvider.privateCfg.setComplete(mergedCfg);

      // This write bypasses setProviderConfig() (the OAuth flow below reads
      // clientId/tenantId straight from the store), so the save's later
      // setProviderConfig sees THIS cfg on both sides of its diff and can't
      // infer the move — `syncFolderPath` would change while the old folder's
      // cursor stays keyed under 'OneDrive'. Raise the signal here instead.
      // Gated because this runs on EVERY save: an unconditional notify would
      // wipe the seq cursor on a no-op save. See `providerConfigChanged$`.
      if (isSyncTargetChanged(existingCfg, mergedCfg)) {
        this._providerManager.notifyProviderTargetChanged();
      }
    }
  }

  async save(): Promise<void> {
    // Check if form is valid
    if (!this.form.valid) {
      // Mark all fields as touched to show validation errors
      this.form.markAllAsTouched();
      SyncLog.err('Sync form validation failed', this.form.errors);
      return;
    }

    await this._waitForCurrentProviderConfig();

    // Explicitly sync form values to _tmpUpdatedCfg in case modelChange didn't fire
    // This is especially important on Android WebView where change detection can be unreliable
    this._tmpUpdatedCfg = {
      ...this._tmpUpdatedCfg,
      ...this.form.value,
    };

    const isInitialSetup = this._tmpUpdatedCfg._isInitialSetup;
    const configToSave = {
      ...this._tmpUpdatedCfg,
      isEnabled: this._tmpUpdatedCfg.isEnabled || !this.isWasEnabled(),
    };
    // These flags drive only the form UI and setup decision.
    delete configToSave._isInitialSetup;
    delete configToSave._activeProviderId;

    const providerId = toSyncProviderId(this._tmpUpdatedCfg.syncProvider);
    // Switching providers is a first setup only when the target has no stored
    // private config. Returning providers must keep their existing encryption
    // contract instead of being offered a new, incompatible key.
    const isProviderSetup =
      isInitialSetup ||
      (providerId !== this._initialProviderId && !this._selectedProviderWasConfigured);
    let selectedProvider: Awaited<ReturnType<SyncProviderManager['getProviderById']>> =
      undefined;
    if (providerId && this._tmpUpdatedCfg.isEnabled) {
      if (providerId === SyncProviderId.OneDrive) {
        await this._persistOneDriveFormCfgBeforeAuth(providerId);
      }

      await this.syncWrapperService.configuredAuthForSyncProviderIfNecessary(providerId);

      // If the provider requires auth (e.g. Dropbox) and is still not ready,
      // the auth dialog was cancelled or failed. Keep the dialog open so the
      // user can retry, and do not persist isEnabled:true with missing credentials
      // (which would trigger the "Sync credentials are missing" snack loop — issue #7131).
      selectedProvider = await this._providerManager.getProviderById(providerId);
      if (selectedProvider?.getAuthHelper && !(await selectedProvider.isReady())) {
        return;
      }
    }

    // The Formly value can briefly retain the previous provider's root-level
    // encryption fields during a provider switch. The selected provider's
    // private config is the authority, so re-derive both fields at the save
    // boundary before any setup prompt or persistence occurs.
    if (providerId) {
      selectedProvider ??= await this._providerManager.getProviderById(providerId);
      const privateCfg = selectedProvider?.privateCfg
        ? await selectedProvider.privateCfg.load()
        : null;
      const encryptionCfg = privateCfg as {
        encryptKey?: string;
        isEncryptionEnabled?: boolean;
      } | null;
      const encryptKey = encryptionCfg?.encryptKey ?? '';
      configToSave.encryptKey = encryptKey;
      configToSave.isEncryptionEnabled =
        providerId === SyncProviderId.SuperSync
          ? (encryptionCfg?.isEncryptionEnabled ?? false)
          : (encryptionCfg?.isEncryptionEnabled ?? !!encryptKey);
    }

    // File-based providers support OPTIONAL E2EE but (unlike SuperSync) have no
    // mandatory-encryption upload guard. So instead of prompting AFTER the first
    // sync (which would already have shipped plaintext, and would race the auto
    // "just enabled" sync), offer to set the encryption password here and persist
    // it as part of THIS config save. The key lands in the provider's privateCfg
    // and `isEncryptionEnabled` in the global config atomically with `isEnabled`,
    // so the normal first sync encrypts from the very first op — no separate
    // snapshot-overwrite, no plaintext-upload window. Skipping keeps today's
    // unencrypted behavior. No network needed, so this also covers offline setup.
    if (
      isProviderSetup &&
      providerId &&
      isFileBasedProviderId(providerId) &&
      !configToSave.isEncryptionEnabled
    ) {
      const encryptKey = await this._collectFileBasedSetupEncryptionKey();
      if (encryptKey) {
        configToSave.encryptKey = encryptKey;
        configToSave.isEncryptionEnabled = true;
      }
    }

    // Commit a pending Electron LocalFile folder pick (#9075) directly before
    // the config save and the closing sync(true) — picking is prepare-only
    // and Save is the commit point. Placed here (after auth checks and the
    // encryption prompt) so no other save step can throw or dead-end between
    // the folder going live and the settings being persisted. On failure,
    // keep the dialog open: the old folder stays live and the user can
    // re-pick or cancel. Saving a different provider skips this; the
    // untouched candidate is discarded when the dialog closes.
    if (providerId === SyncProviderId.LocalFile) {
      const isCommitOk = await this._commitPendingLocalFileDir();
      if (!isCommitOk) {
        return;
      }
    }

    await this.syncConfigService.updateSettingsFromForm(configToSave as SyncConfig, true);
    this._matDialogRef.close();

    // Enabling SuperSync from a previously-disabled state: arm the one-time setup
    // encryption modal for the setup sync. Done OUTSIDE the isOnline() guard because
    // an offline save still needs the flag armed for whenever the setup sync finally
    // runs (else the prompt is silently skipped and the account syncs unencrypted).
    // Established/returning accounts are nudged by the calm migration banner instead.
    if (isProviderSetup && providerId === SyncProviderId.SuperSync) {
      this.syncWrapperService.markPromptEncryptionAfterSetupSync();
    }

    if (isOnline()) {
      this.syncWrapperService.sync(true);
    }
  }

  /**
   * Commits the main-side pending LocalFile folder pick (#9075) straight over
   * the Electron bridge — like the picker itself, the pick lifecycle is
   * main-owned and never round-trips a path through the renderer (#8228).
   * Returns false when persisting failed (folder deleted between pick and
   * Save, EACCES) — the candidate is kept main-side so a retry stays loud.
   * No-op (true) on platforms without a main-side pending slot (Android/web)
   * and when nothing was picked this session.
   */
  private async _commitPendingLocalFileDir(): Promise<boolean> {
    if (!window.ea?.commitPickedDirectory) {
      return true;
    }
    try {
      const committed = await window.ea.commitPickedDirectory();
      // Main reports persist/validation failure as a safe Error VALUE (same
      // contract as the other file-sync IPCs) — treat it as the failure path.
      if (committed instanceof Error) {
        throw committed;
      }
      if (committed?.isChanged) {
        // The commit persists main-side, bypassing setProviderConfig(), so no
        // config diff exists to infer the target move from — assert it
        // explicitly. Gated on isChanged: re-picking the already-configured
        // folder must not wipe per-target sync state (cursor/rev caches).
        // On first-ever setup this double-fires (setProviderConfig's !prevCfg
        // diff also reports a move) — benign, as no per-target state exists
        // yet to wipe; do not "fix" it by skipping this notify, or an
        // existing-config folder move would go unsignalled.
        this._providerManager.notifyProviderTargetChanged();
      }
      return true;
    } catch (e) {
      SyncLog.err('LocalFile folder commit failed', { name: _redactErrorName(e) });
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SYNC.FORM.LOCAL_FILE.S_COMMIT_FOLDER_ERROR,
      });
      return false;
    }
  }

  /**
   * Fire-and-forget: dropping the candidate must never block dialog close.
   * Straight over the Electron bridge on purpose — routing through
   * getProviderById() would lazy-load every provider bundle on each dialog
   * close just to clear a slot that is usually empty. No-op outside Electron.
   */
  private _discardPendingLocalFileDir(): void {
    window.ea?.discardPickedDirectory?.().catch((e) => {
      SyncLog.err('LocalFile pending folder discard failed', {
        name: _redactErrorName(e),
      });
    });
  }

  /**
   * Open the encryption dialog in collect-only mode to gather an optional
   * setup password for a file-based provider. Returns the password, or `null`
   * if the user skipped. Performs no side effect — the caller persists the key
   * as part of the sync config so the normal first sync encrypts from op #1.
   */
  private async _collectFileBasedSetupEncryptionKey(): Promise<string | null> {
    const { DialogEnableEncryptionComponent } =
      await import('../dialog-enable-encryption/dialog-enable-encryption.component');
    const dialogRef = this._matDialog.open(DialogEnableEncryptionComponent, {
      autoFocus: DIALOG_AUTO_FOCUS_TYPING,
      width: '450px',
      disableClose: true,
      data: {
        providerType: 'file-based',
        initialSetup: true,
        collectPasswordOnly: true,
      },
    });
    const result = await firstValueFrom(dialogRef.afterClosed());
    return result?.success && result.password ? result.password : null;
  }

  updateTmpCfg(cfg: SyncFormModel): void {
    this._keepDraftBeforeSwitch(toSyncProviderId(cfg.syncProvider));
    // Keep the object reference: these values come from Formly, and a new
    // reference would make it rebuild the form on every keystroke.
    Object.assign(this._tmpUpdatedCfg, cfg);
  }

  async reauth(): Promise<void> {
    const providerId = toSyncProviderId(this._tmpUpdatedCfg.syncProvider);
    if (!providerId) {
      return;
    }
    try {
      if (providerId === SyncProviderId.OneDrive) {
        await this._persistOneDriveFormCfgBeforeAuth(providerId);
      }

      const result =
        await this.syncWrapperService.configuredAuthForSyncProviderIfNecessary(
          providerId,
          true,
        );
      if (result.wasConfigured) {
        this._snackService.open({
          type: 'SUCCESS',
          msg: T.F.SYNC.FORM.REAUTH_SUCCESS,
        });
      }
    } catch (e) {
      // Log history is exportable, so log only a redacted discriminator —
      // never raw `Error.message` (which can carry tokens / URLs / stacks).
      // The user-facing snack just shows the static "credentials missing"
      // copy; INCOMPLETE_CFG has no error placeholder, so no leak path.
      SyncLog.err('Re-auth failed', { name: _redactErrorName(e) });
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SYNC.S.INCOMPLETE_CFG,
      });
    }
  }

  /** Confirmation handled inside `SyncWrapperService.forceUpload` (native
   *  confirm, shared with snackbar action callers). The clean slate deletes
   *  remote ops this device could not decrypt, so name those first (#9256). */
  forceOverwrite(): void {
    if (!this._syncLocalStateService.confirmOverwriteOfUndecryptableRemoteOps()) {
      return;
    }
    this.syncWrapperService.forceUpload();
  }

  restoreFromHistory(): void {
    this._matDialog.open(DialogRestorePointComponent, {
      width: '500px',
      maxWidth: '90vw',
    });
  }

  showDevices(): void {
    this._matDialog
      .open<DialogSyncDevicesComponent, undefined, boolean>(DialogSyncDevicesComponent, {
        width: '500px',
        maxWidth: '90vw',
      })
      .afterClosed()
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((didSignOut) => {
        // A sign-out stored a fresh access token, but this dialog's Formly
        // model was seeded with the now-revoked one and Save merges non-empty
        // form values over saved cfg (`_updatePrivateConfig`) — a Save here
        // would silently write the dead token back. End the settings session
        // instead of re-seeding a live Formly model.
        if (didSignOut === true) {
          this._matDialogRef.close();
        }
      });
  }
}

/**
 * Coarse, redacted discriminator for an unknown thrown value — safe for
 * exportable log history. Returns the Error subclass name for instances
 * (e.g. "TypeError") and a single bucket for everything else.
 */
const _redactErrorName = (e: unknown): string =>
  e instanceof Error ? e.name : 'UnknownError';

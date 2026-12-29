import { DestroyRef, inject, Injectable, Injector } from '@angular/core';
import { BehaviorSubject, combineLatest, firstValueFrom, Observable, of } from 'rxjs';
import { GlobalConfigService } from '../../features/config/global-config.service';
import {
  distinctUntilChanged,
  filter,
  first,
  map,
  shareReplay,
  switchMap,
  timeout,
} from 'rxjs/operators';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import {
  LockAcquisitionTimeoutError,
  LocalDataConflictError,
  WebCryptoNotAvailableError,
  MissingRefreshTokenAPIError,
  SyncEpochChangedError,
} from '../../op-log/core/errors/sync-errors';
import { SyncConfig } from '../../features/config/global-config.model';
import { TranslateService } from '@ngx-translate/core';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { SnackService } from '../../core/snack/snack.service';
import {
  AuthFailSPError,
  DecryptError,
  DecryptNoPasswordError,
  EncryptNoPasswordError,
  MissingCredentialsSPError,
  NetworkUnavailableSPError,
  SyncProviderId,
  SyncStatus,
  toSyncProviderId,
} from '../../op-log/sync-exports';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { T } from '../../t.const';
import { getSyncErrorStr } from './get-sync-error-str';
import { showSetupHint } from './show-setup-hint';
import { DialogConflictResolutionResult } from './sync.model';
import { DialogSyncConflictComponent } from './dialog-sync-conflict/dialog-sync-conflict.component';

import { DialogHandleDecryptErrorComponent } from './dialog-handle-decrypt-error/dialog-handle-decrypt-error.component';
import { DialogEnterEncryptionPasswordComponent } from './dialog-enter-encryption-password/dialog-enter-encryption-password.component';
import { SyncLog } from '../../core/log';
import { SuperSyncEncryptionPromptService } from './super-sync-encryption-prompt.service';
import { getEffectiveSyncCfg } from './get-effective-sync-cfg.util';
import { SyncProviderAuthService } from './sync-provider-auth.service';
import { promiseTimeout } from '../../util/promise-timeout';
import { devError } from '../../util/dev-error';
import { confirmDialog } from '../../util/native-dialogs';
import { UserInputWaitStateService } from './user-input-wait-state.service';
import { SYNC_WAIT_TIMEOUT_MS } from './sync.const';
import {
  isSyncIncompatibleVersionError,
  SyncIncompatibleVersionNoticeService,
} from './sync-incompatible-version-notice.service';
import { SuperSyncStatusService } from '../../op-log/sync/super-sync-status.service';
import { SuperSyncWebSocketService } from '../../op-log/sync/super-sync-websocket.service';
import { WsTriggeredDownloadService } from '../../op-log/sync/ws-triggered-download.service';
import { TrackingPresenceService } from '../../features/tracking-presence/tracking-presence.service';
import { RemoteTrackingAndroidNotifierService } from '../../features/tracking-presence/remote-tracking-android-notifier.service';
import { IS_ELECTRON } from '../../app.constants';
import { FieldSyncService } from '../../field-sync/field-sync.service';
import { SyncCycleGuardService } from '../../op-log/sync/sync-cycle-guard.service';
import { WrappedProviderService } from '../../op-log/sync-providers/wrapped-provider.service';
import { isSuperSyncWebSocketAccess } from '@sp/sync-providers/super-sync';
import { isTransientNetworkError } from '@sp/sync-providers/http';
import { HydrationStateService } from '../../op-log/apply/hydration-state.service';
import { forceUploadConfirmKey, ForceUploadTriggerSource } from './force-upload-trigger';

@Injectable({
  providedIn: 'root',
})
export class SyncWrapperService {
  private _providerManager = inject(SyncProviderManager);
  private _globalConfigService = inject(GlobalConfigService);
  private _translateService = inject(TranslateService);
  private _snackService = inject(SnackService);
  private _matDialog = inject(MatDialog);

  private _userInputWaitState = inject(UserInputWaitStateService);
  private _incompatibleVersionNotice = inject(SyncIncompatibleVersionNoticeService);
  private _superSyncStatusService = inject(SuperSyncStatusService);
  private _superSyncWsService = inject(SuperSyncWebSocketService);
  private _wsDownloadService = inject(WsTriggeredDownloadService);
  private _trackingPresenceService = inject(TrackingPresenceService);
  private _remoteTrackingNotifier = inject(RemoteTrackingAndroidNotifierService);
  private _fieldSync = inject(FieldSyncService);
  private _syncCycleGuard = inject(SyncCycleGuardService);
  private _wrappedProvider = inject(WrappedProviderService);
  private _hydrationState = inject(HydrationStateService);
  // For click-time resolution of SuperSyncEncryptionSetupService only — it
  // injects this service, so a constructor-time inject would be circular.
  private _injector = inject(Injector);
  private _encryptionPrompt = inject(SuperSyncEncryptionPromptService);
  private _providerAuth = inject(SyncProviderAuthService);

  syncState$ = this._providerManager.syncStatus$;

  syncCfg$: Observable<SyncConfig> = this._globalConfigService.cfg$.pipe(
    map((cfg) => getEffectiveSyncCfg(cfg?.sync)),
  );
  syncProviderId$: Observable<SyncProviderId | null> = this.syncCfg$.pipe(
    map((cfg) => toSyncProviderId(cfg.syncProvider)),
  );

  private _destroyRef = inject(DestroyRef);

  // Disconnect WebSocket when sync provider changes away from SuperSync or sync is disabled
  private _wsProviderCleanup = this._providerManager.activeProviderId$
    .pipe(distinctUntilChanged(), takeUntilDestroyed(this._destroyRef))
    .subscribe((providerId) => {
      if (providerId !== SyncProviderId.SuperSync) {
        this.disconnectWebSocket();
      }
    });

  /**
   * Sync interval in milliseconds.
   * - When WebSocket is connected: 5 minutes (health check only)
   * - When WebSocket is disconnected: 1 minute for SuperSync
   * - Other providers: user-configured value, or 0 (no automatic triggers) for manual sync only
   */
  syncInterval$: Observable<number> = combineLatest([
    this.syncCfg$,
    toObservable(this._superSyncWsService.isConnected),
  ]).pipe(
    map(([cfg, wsConnected]) => {
      if (cfg.isManualSyncOnly) return 0;
      if (cfg.syncProvider === SyncProviderId.SuperSync) {
        return wsConnected ? 300_000 : 60_000;
      }
      return cfg.syncInterval;
    }),
    distinctUntilChanged(),
  );

  isEnabledAndReady$: Observable<boolean> = this._providerManager.isProviderReady$;

  // NOTE we don't use this._pfapiService.isSyncInProgress$ since it does not include handling and re-init view model
  private _isSyncInProgress$ = new BehaviorSubject(false);
  isSyncInProgress$ = this._isSyncInProgress$.asObservable();

  /**
   * Flag to block sync during critical encryption operations (password change, enable/disable).
   * When true, sync() will skip and return immediately. This prevents race conditions where
   * sync could read partial encryption state during password change.
   */
  private _isEncryptionOperationInProgress$ = new BehaviorSubject(false);

  /** Serializes runWithSyncBlocked invocations — see its doc (#9074). */
  private _syncBlockedChain: Promise<unknown> = Promise.resolve();

  /**
   * Observable form of {@link isEncryptionOperationInProgress}, for consumers
   * that need an edge rather than a point-in-time read (the getter cannot tell
   * a waiter when the operation ends). Same coverage as the getter: everything
   * routed through `runWithSyncBlocked()` — password change, enable/disable
   * encryption, and `forceUpload()`, which `isSyncInProgress$` does NOT span.
   */
  readonly isEncryptionOperationInProgress$: Observable<boolean> =
    this._isEncryptionOperationInProgress$.asObservable();

  /**
   * When true, encryption-related dialogs (missing password, decrypt error) are suppressed.
   * Set after the user cancels a dialog so they can navigate to settings to change the password
   * without being blocked by recurring auto-sync dialogs. Cleared when encryption config changes.
   */
  private _suppressEncryptionDialogs = false;

  /**
   * Tracks consecutive SuperSync AuthFailSPError occurrences.
   * Tolerates up to 2 transient 401s (e.g. infrastructure errors);
   * on the 3rd consecutive failure, clears the token so re-auth dialog opens.
   * Reset to 0 on any successful sync or any non-auth error.
   */
  private _consecutiveSuperSyncAuthFailures = 0;

  /**
   * Observable for UI: true when all local changes have been uploaded.
   * Used for all sync providers to show the single checkmark indicator.
   */
  hasNoPendingOps$: Observable<boolean> = toObservable(
    this._superSyncStatusService.hasNoPendingOps,
  ).pipe(distinctUntilChanged(), shareReplay(1));

  /**
   * Observable for UI: true when sync is confirmed fully in sync
   * (no pending ops AND remote recently checked within 1 minute).
   * Used for all sync providers to show the double checkmark indicator.
   */
  superSyncIsConfirmedInSync$: Observable<boolean> = toObservable(
    this._superSyncStatusService.isConfirmedInSync,
  ).pipe(distinctUntilChanged(), shareReplay(1));

  isSyncInProgressSync(): boolean {
    return this._isSyncInProgress$.getValue();
  }

  /**
   * Returns true if an encryption operation (password change, enable/disable) is in progress.
   * Used by ImmediateUploadService to avoid uploading during critical encryption operations.
   */
  get isEncryptionOperationInProgress(): boolean {
    return this._isEncryptionOperationInProgress$.getValue();
  }

  /**
   * Clears the suppression flag so encryption dialogs can appear again.
   * Called after the user changes the encryption password via settings.
   */
  clearEncryptionDialogSuppression(): void {
    this._suppressEncryptionDialogs = false;
  }

  afterCurrentSyncDoneOrSyncDisabled$: Observable<unknown> = this.isEnabledAndReady$.pipe(
    switchMap((isEnabled) =>
      isEnabled
        ? this._isSyncInProgress$.pipe(
            filter((isInProgress) => !isInProgress),
            timeout({
              each: SYNC_WAIT_TIMEOUT_MS,
              with: () =>
                // If waiting for user input, don't error - just wait indefinitely
                this._userInputWaitState.isWaitingForUserInput$.pipe(
                  switchMap((isWaiting) => {
                    if (isWaiting) {
                      // Continue waiting for sync to complete (no timeout)
                      return this._isSyncInProgress$.pipe(
                        filter((isInProgress) => !isInProgress),
                      );
                    }
                    devError('Sync wait timeout exceeded');
                    return of(undefined);
                  }),
                ),
            }),
          )
        : of(undefined),
    ),
    first(),
  );

  /**
   * @param isUserTriggered  `true` when the sync was explicitly requested by the
   *   user (sync button, saving sync config). Automatic syncs (app resume/focus,
   *   interval, internal retries) pass `false` so that transient network failures
   *   — common right after Android wakes from Doze, before sockets/DNS recover —
   *   stay silent instead of flashing a self-healing "temporary network problem"
   *   snackbar the user never asked about. The next sync cycle retries anyway.
   * @param opts.suppressEncryptionRequiredSnack  Skips ONLY the persistent
   *   "encryption required" snack for this run (all other user-facing errors
   *   still surface). Passed by SuperSyncEncryptionSetupService's preflight,
   *   which already owns the encryption-setup interaction — without it, the
   *   preflight would re-arm the very snack whose click started the flow.
   */
  async sync(
    isUserTriggered = false,
    opts?: { suppressEncryptionRequiredSnack?: boolean },
  ): Promise<SyncStatus | 'HANDLED_ERROR'> {
    // Block sync if encryption operation is in progress (password change, enable/disable)
    if (this._isEncryptionOperationInProgress$.getValue()) {
      SyncLog.log('Sync blocked: encryption operation in progress');
      return 'HANDLED_ERROR';
    }

    // Clear suppression so encryption dialogs can appear again on each sync attempt
    this._suppressEncryptionDialogs = false;

    // Race condition fix: Check-and-set atomically before starting sync
    if (this._isSyncInProgress$.getValue()) {
      SyncLog.log('Sync already in progress, skipping concurrent sync attempt');
      return 'HANDLED_ERROR';
    }
    this._isSyncInProgress$.next(true);

    // #8309: claim the in-tab sync cycle so the conflict-gate decision,
    // setLastServerSeq, and the session-validation latch are serialized against
    // the side channels (immediate upload / WS download). Both this claim and
    // the re-entry check above are synchronous (no await between), so the
    // check-and-set stays atomic. If a (short-lived) side channel is mid-cycle
    // we skip rather than block — the next trigger retries. Released in the
    // finally below.
    if (!this._syncCycleGuard.tryBegin()) {
      this._isSyncInProgress$.next(false);
      SyncLog.log('Sync skipped: another sync cycle is in progress');
      return 'HANDLED_ERROR';
    }
    // Open before any async work — see `HydrationStateService.isInSyncWindow`.
    // Pass 0 to disable the failsafe: the `finally` block below is the
    // authoritative close, and a slow sync (provider I/O > 2s) would
    // otherwise expire the timer mid-sync and leave a stale-state gap.
    this._hydrationState.openSyncWindow(0);
    // Set SYNCING status so ImmediateUploadService knows not to interfere
    this._providerManager.setSyncStatus('SYNCING');
    const result = await this._sync(
      isUserTriggered,
      opts?.suppressEncryptionRequiredSnack === true,
    ).finally(() => {
      this._isSyncInProgress$.next(false);
      this._hydrationState.closeSyncWindow();
      this._syncCycleGuard.end();
      // Safeguard: if _sync() threw or completed without setting a final status,
      // reset from SYNCING to UNKNOWN_OR_CHANGED to avoid getting stuck in SYNCING state
      if (this._providerManager.isSyncInProgress) {
        this._providerManager.setSyncStatus('UNKNOWN_OR_CHANGED');
      }
    });

    // After any successful sync, prompt for encryption if SuperSync is active
    // without it. This ensures data is downloaded and merged first, preventing
    // data loss. Note: a successful sync now returns UpdateRemote when data
    // changed and InSync only when nothing changed (discussion #7196), so this
    // gate must accept both — only HANDLED_ERROR skips the prompt.
    if (result !== 'HANDLED_ERROR') {
      this._promptSuperSyncEncryptionIfNeeded().catch((err) => {
        SyncLog.err('Error prompting for encryption:', err);
      });
    }

    return result;
  }

  /**
   * Runs a destructive config operation (encryption password change,
   * enable/disable, force upload) with sync excluded (#9074):
   *
   * 1. Serializes concurrent invocations — two destructive ops must not fence
   *    each other via the epoch bump or clear the block flag while the other
   *    still runs.
   * 2. Blocks NEW cycles first (all three cycle entry points gate on the flag
   *    synchronously before claiming the cycle guard).
   * 3. Bumps the sync epoch, so an ALREADY-RUNNING cycle aborts at its next
   *    fenced write even if the drain below times out.
   * 4. Drains the main sync AND any side-channel cycle holding the
   *    SyncCycleGuardService (bounded; throws on timeout). The drain is
   *    load-bearing on top of the fence: the fence cannot recall request
   *    bytes already on the wire, so the destructive remote write must not
   *    start until the stale cycle has settled.
   * 5. Runs the operation, then unblocks.
   *
   * @param operation - The async operation to run with sync blocked
   * @returns The result of the operation
   */
  async runWithSyncBlocked<T>(operation: () => Promise<T>): Promise<T> {
    const run = (): Promise<T> => this._runWithSyncBlockedExclusive(operation);
    const result = this._syncBlockedChain.then(run, run);
    // Chain regardless of outcome; errors surface to this invocation's caller.
    this._syncBlockedChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async _runWithSyncBlockedExclusive<T>(operation: () => Promise<T>): Promise<T> {
    // Block new cycles BEFORE draining — a drain-first order would be stale
    // the moment it resolves (the pre-#9074 TOCTOU).
    this._isEncryptionOperationInProgress$.next(true);
    SyncLog.log('Sync blocked for destructive config operation');

    try {
      this._providerManager.bumpSyncEpoch('destructive config operation');

      // Wait for any ongoing main sync to complete (with timeout)
      if (this._isSyncInProgress$.getValue()) {
        SyncLog.log(
          'Waiting for ongoing sync to complete before destructive operation...',
        );
        try {
          // Race between sync completing and timeout
          await Promise.race([
            firstValueFrom(
              this._isSyncInProgress$.pipe(filter((inProgress) => !inProgress)),
            ),
            promiseTimeout(SYNC_WAIT_TIMEOUT_MS).then(() => {
              throw new Error('Timeout waiting for sync');
            }),
          ]);
        } catch (e) {
          throw new Error(
            'Cannot change encryption settings: sync timed out. Please try again.',
          );
        }
      }

      // Also drain the side channels (immediate upload / WS download): they
      // never set _isSyncInProgress$ but do hold the cycle guard — the exact
      // gap behind #9074. Bounded because a cycle can legitimately hold the
      // guard across a user conflict dialog.
      const isGuardFree = await this._syncCycleGuard.waitUntilFree(SYNC_WAIT_TIMEOUT_MS);
      if (!isGuardFree) {
        throw new Error(
          'Cannot change sync settings: an active sync cycle did not finish in time. Please try again.',
        );
      }

      return await operation();
    } finally {
      // Unblock sync
      this._isEncryptionOperationInProgress$.next(false);
      SyncLog.log('Sync unblocked after destructive config operation');
    }
  }

  /**
   * Connects the WebSocket for real-time sync notifications.
   * Called after a successful SuperSync sync cycle.
   */
  async connectWebSocket(): Promise<void> {
    const providerId = await firstValueFrom(this._providerManager.activeProviderId$);
    if (providerId !== SyncProviderId.SuperSync) {
      return;
    }

    const provider = await this._providerManager.getProviderById(
      SyncProviderId.SuperSync,
    );
    if (!provider) {
      SyncLog.warn(
        'SyncWrapperService: No SuperSync provider found for WebSocket connection',
      );
      return;
    }

    if (!isSuperSyncWebSocketAccess(provider)) {
      SyncLog.warn(
        'SyncWrapperService: SuperSync provider does not expose WebSocket access',
      );
      return;
    }
    const ws = await provider.getWebSocketParams();
    if (!ws) {
      SyncLog.warn(
        'SyncWrapperService: No WebSocket params available from SuperSync provider',
      );
      return;
    }

    await this._superSyncWsService.connect(ws.baseUrl, ws.accessToken, provider);
    this._wsDownloadService.start();
  }

  /**
   * Starts/stops tracking presence per the experimental opt-in. Runs after
   * EVERY SuperSync sync cycle (not just on connect — the socket stays up for
   * days), so toggling the setting takes effect on the next sync. Both
   * start() and stop() are idempotent.
   *
   * The opt-in lives in the SuperSync provider's private config (the same
   * per-device store the checkbox reads/writes, never uploaded), NOT the
   * global config: it is a per-device choice — a device syncing global config
   * from a device that opted in must not silently start broadcasting too.
   */
  private async _applyTrackingPresenceGate(): Promise<void> {
    let isEnabled = false;
    try {
      const provider = await this._providerManager.getProviderById(
        SyncProviderId.SuperSync,
      );
      const privateCfg = provider ? await provider.privateCfg.load() : null;
      isEnabled = !!(privateCfg as { isTrackingPresenceEnabled?: boolean } | null)
        ?.isTrackingPresenceEnabled;
    } catch (err) {
      SyncLog.warn('SyncWrapperService: Failed to read presence opt-in', err);
    }
    if (isEnabled) {
      this._trackingPresenceService.start();
      this._remoteTrackingNotifier.start();
    } else {
      this._remoteTrackingNotifier.stop();
      // Opt-out path: the socket stays up, so the final frame goes out on its
      // own — nothing to wait for here.
      void this._trackingPresenceService.stop();
    }
  }

  /**
   * Disconnects the WebSocket and stops WS-triggered downloads.
   */
  disconnectWebSocket(): void {
    this._remoteTrackingNotifier.stop();
    const presenceFlushed = this._trackingPresenceService.stop();
    this._wsDownloadService.stop();
    // The producer's final `stopped` frame cannot be sent synchronously (key
    // resolution + WebCrypto encryption are async) and needs the socket alive
    // to reach the wire. Closing in the same tick drops it and leaves the
    // user's other devices on a phantom session for up to 30min, so close only
    // once the frame has been handed to the WebSocket. The handle always
    // settles (see TrackingPresenceService.stop).
    void presenceFlushed.finally(() => this._superSyncWsService.disconnect());
  }

  private async _sync(
    isUserTriggered: boolean,
    isEncryptionRequiredSnackSuppressed: boolean,
  ): Promise<SyncStatus | 'HANDLED_ERROR'> {
    const providerId = await firstValueFrom(this.syncProviderId$);
    if (!providerId) {
      throw new Error('No Sync Provider for sync()');
    }

    return this._syncBody(
      providerId,
      isUserTriggered,
      isEncryptionRequiredSnackSuppressed,
    );
  }

  private async _syncBody(
    providerId: SyncProviderId,
    isUserTriggered: boolean,
    isEncryptionRequiredSnackSuppressed: boolean,
  ): Promise<SyncStatus | 'HANDLED_ERROR'> {
    try {
      // Get the sync-capable version of the provider
      // - SuperSync: returned as-is (already implements OperationSyncCapable)
      // - File-based (Dropbox, WebDAV, LocalFile): wrapped with FileBasedSyncAdapterService
      //
      // #9074: the (provider, epoch) pair MUST be read in one synchronous block
      // — a provider switch swaps the object and bumps the epoch in one
      // synchronous block on its side, so a same-block read is always
      // consistent. Capturing the epoch earlier (at the cycle claim) let a
      // switch complete in the awaits between, handing this cycle the NEW
      // provider with a STALE epoch — a spurious fence abort on the first
      // post-switch sync.
      const rawProvider = this._providerManager.getActiveProvider();
      const fenceEpoch = this._providerManager.syncEpoch;
      const syncCapableProvider = await this._wrappedProvider.getOperationSyncCapable(
        rawProvider,
        { fenceEpoch },
      );

      if (!syncCapableProvider) {
        SyncLog.warn('SyncWrapperService: Provider does not support operation sync');
        return SyncStatus.InSync;
      }

      // Perform actual sync: download first, then upload
      SyncLog.log('SyncWrapperService: Starting op-log sync...');

      // Detect a switch of provider or account: force fresh download to trigger conflict dialog
      const isTargetSwitch = await this._providerManager.isSyncTargetSwitch(rawProvider!);
      if (isTargetSwitch) {
        SyncLog.warn(
          `SyncWrapperService: Sync target switch detected (now ${providerId}). ` +
            'Forcing download from seq 0 for fresh state comparison.',
        );
      }

      // One request does both ways. The second one sends what was changed meanwhile, or
      // finds out that there is no password yet.
      const received = await this._fieldSync.download(
        syncCapableProvider,
        isTargetSwitch,
      );
      // Auth is confirmed working if download didn't throw AuthFailSPError.
      // Reset here rather than only at InSync so early returns (cancelled,
      // LWW pending, payload rejected) also break the consecutive-failure chain.
      this._consecutiveSuperSyncAuthFailures = 0;
      // Track the successfully synced provider for switch detection on next sync
      this._providerManager.setLastSyncedProviderId(providerId);

      const uploaded = await this._fieldSync.upload(syncCapableProvider);
      if (uploaded.isKeyMissing) {
        SyncLog.log(
          'SyncWrapperService: Upload skipped — encryption required but no key configured. ' +
            'Reporting UNKNOWN_OR_CHANGED (sync paused until encryption is set up).',
        );
        this._providerManager.setSyncStatus('UNKNOWN_OR_CHANGED');
        // Fresh setup already opens its dedicated modal after this sync, and the
        // encryption-setup preflight already owns the interaction — both would
        // otherwise get a duplicate persistent snack.
        if (
          isUserTriggered &&
          !isEncryptionRequiredSnackSuppressed &&
          !this._encryptionPrompt.isArmedForSetupSync
        ) {
          this._snackService.open({
            msg: T.F.SYNC.S.ENCRYPTION_REQUIRED_FOR_SUPERSYNC,
            type: 'WARNING',
            actionStr: T.F.SYNC.FORM.SUPER_SYNC.SETUP_ENCRYPTION_BTN,
            actionFn: async () => {
              // This snack can sit for hours, and the enable dialog deletes ALL
              // server data before re-uploading local state — a peer may have
              // enabled encryption and uploaded newer data meanwhile. NEVER open
              // the dialog directly from here: the setup flow re-syncs first and
              // re-checks the key is still missing (a now-encrypted remote
              // surfaces as DecryptNoPasswordError → enter-password flow).
              // Resolved lazily via the injector — the flow service injects this
              // service, so a constructor-time reference would be circular.
              const { SuperSyncEncryptionSetupService } =
                await import('./super-sync-encryption-setup.service');
              await this._injector
                .get(SuperSyncEncryptionSetupService)
                .syncThenOfferSetup();
            },
            // Persistent (duration 0): must survive the header's routine
            // "sync complete" snack that lands right after this one — the snack
            // slot's persistent-action rule keeps it on top. Cost: it also holds
            // back later non-persistent snacks until dismissed/actioned, which is
            // accepted for an actionable "sync is paused" state; a stale click
            // degrades safely via the guarded flow above.
            config: { duration: 0 },
          });
        }
        return SyncStatus.UpdateRemote;
      }

      // Mark as in-sync for all providers after successful sync
      this._providerManager.setSyncStatus('IN_SYNC');
      SyncLog.log('SyncWrapperService: Sync complete, status=IN_SYNC');

      // Did this sync actually move any data (either direction)? Used by the
      // sync button to show "Data successfully synced" vs "Already in sync"
      // (discussion #7196). UpdateRemote is reused here as the generic
      // "data changed this sync" status — the only consumer that inspects the
      // return value (main-header) treats all UpdateLocal/UpdateRemote variants
      // identically, so no new enum value is needed.
      const didChange = received + uploaded.received + uploaded.sent > 0;

      // Connect WebSocket after first successful SuperSync sync (fire-and-forget)
      if (
        providerId === SyncProviderId.SuperSync &&
        !this._superSyncWsService.isConnected()
      ) {
        this.connectWebSocket().catch((err) => {
          SyncLog.warn(
            'SyncWrapperService: WebSocket connection failed, will retry on next sync',
            err,
          );
        });
      }
      if (providerId === SyncProviderId.SuperSync) {
        // Must run every cycle, NOT only inside connectWebSocket(): the socket
        // stays connected for days, so gating there would make toggling the
        // presence setting (an opt-OUT too) silently do nothing until reconnect.
        this._applyTrackingPresenceGate().catch((err) => {
          SyncLog.warn('SyncWrapperService: Failed to apply presence setting', err);
        });
      }

      return didChange ? SyncStatus.UpdateRemote : SyncStatus.InSync;
    } catch (error) {
      // DecryptNoPasswordError is expected control flow, not a failure: it signals the
      // app to prompt for the encryption password (handled below). The download/upload
      // service already logged it at the right severity — quiet for a fresh-client
      // onboarding prompt, loud for the dropped-credential signature. Re-logging it here
      // at error level would re-raise the very noise that scoping was meant to remove.
      if (!(error instanceof DecryptNoPasswordError)) {
        SyncLog.err(error);
      }

      // Reset consecutive SuperSync auth failure counter for non-auth errors.
      // Only AuthFailSPError for SuperSync should accumulate the counter.
      if (
        !(error instanceof AuthFailSPError) ||
        providerId !== SyncProviderId.SuperSync
      ) {
        this._consecutiveSuperSyncAuthFailures = 0;
      }

      if (
        showSetupHint(error, isUserTriggered, this._snackService, this._providerManager)
      ) {
        return 'HANDLED_ERROR';
      } else if (
        error instanceof AuthFailSPError ||
        error instanceof MissingRefreshTokenAPIError ||
        error instanceof MissingCredentialsSPError
      ) {
        this._providerManager.setSyncStatus('ERROR');
        this._superSyncStatusService.clearScope();
        // Clear stale auth credentials so isReady() returns false and re-auth dialog opens.
        // SuperSync AuthFailSPError gets special handling: tolerate up to 2 transient 401s
        // (e.g. infrastructure errors returning 401 instead of 500), but on the 3rd
        // consecutive failure, clear the token to break the stale-credential loop.
        // Dropbox clears its refreshable OAuth token immediately so its re-auth flow
        // works. WebDAV/Nextcloud intentionally do NOT clear: the credential is a
        // user-typed (often irrecoverable) password, not a refreshable token — they
        // expose no clearAuthCredentials hook, so clearAuthCredentials() below is a
        // no-op for them and the actionable snackbar handles recovery without
        // destroying the user's config. See issue #7616 — do NOT re-add a WebDAV
        // clearAuthCredentials override.
        let skipClear = false;
        if (error instanceof AuthFailSPError && providerId === SyncProviderId.SuperSync) {
          this._consecutiveSuperSyncAuthFailures++;
          // The 401 may be another browser tab having rotated the token on
          // the shared store ("sign out other devices"): this tab's cached
          // cfg keeps serving the revoked token. Drop the cache so the next
          // attempt reads the current token from disk — a genuine rotation
          // then succeeds and resets the counter instead of striking out
          // and wiping the fresh token via clearAuthCredentials below.
          try {
            await this._providerManager.invalidateCredentialCache(providerId);
          } catch (invalidateError) {
            SyncLog.err('Failed to invalidate credential cache:', invalidateError);
          }
          if (this._consecutiveSuperSyncAuthFailures < 3) {
            skipClear = true;
          } else {
            this._consecutiveSuperSyncAuthFailures = 0;
          }
        }
        if (providerId && !skipClear) {
          try {
            await this._providerManager.clearAuthCredentials(providerId);
          } catch (clearError) {
            SyncLog.err('Failed to clear stale auth credentials:', clearError);
          }
        }

        // Show different messages for server rejection vs missing credentials
        if (error instanceof AuthFailSPError) {
          this._snackService.open({
            msg: T.F.SYNC.S.AUTH_TOKEN_REJECTED,
            translateParams: { reason: error.message },
            type: 'ERROR',
            actionFn: () => this._openSyncCfgDialog(),
            actionStr: T.F.SYNC.S.BTN_CONFIGURE,
          });
        } else {
          this._snackService.open({
            msg: T.F.SYNC.S.INCOMPLETE_CFG,
            type: 'ERROR',
            actionFn: () => this._openSyncCfgDialog(),
            actionStr: T.F.SYNC.S.BTN_CONFIGURE,
          });
        }
        return 'HANDLED_ERROR';
      } else if (isSyncIncompatibleVersionError(error)) {
        this._incompatibleVersionNotice.show(error);
        return 'HANDLED_ERROR';
      } else if (
        error instanceof DecryptNoPasswordError ||
        // Upload-side twin (GHSA-9544-hjjr-fg8h): encryption is enabled but the
        // key is gone (dropped credentials) — same recovery as the download
        // case: prompt for the password instead of syncing plaintext.
        error instanceof EncryptNoPasswordError
      ) {
        this._handleMissingPasswordDialog();
        return 'HANDLED_ERROR';
      } else if (error instanceof DecryptError) {
        this._handleDecryptionError();
        return 'HANDLED_ERROR';
      } else if (error instanceof LockAcquisitionTimeoutError) {
        SyncLog.err(
          `Lock acquisition timed out for "${error.lockName}" after ${error.timeoutMs}ms`,
        );
        // Self-healing like the network/timeout branches below: the lock is held
        // by another in-flight op-log operation (compaction, a prior cycle, a
        // queued write) and the next sync cycle retries once it frees. Since
        // #8306 a lock timeout no longer wedges the write queue, so for automatic
        // syncs (resume/focus/interval) the snack would just flash and vanish on
        // its own — only surface it when the user explicitly asked to sync.
        if (isUserTriggered) {
          this._snackService.open({
            msg: T.F.SYNC.S.LOCK_TIMEOUT_ERROR,
            type: 'ERROR',
          });
        }
        return 'HANDLED_ERROR';
      } else if (error instanceof LocalDataConflictError) {
        return this._handleDataConflict();
      } else if (error instanceof WebCryptoNotAvailableError) {
        // WebCrypto (crypto.subtle) is unavailable in insecure contexts
        // (e.g., Android Capacitor serves from http://localhost)
        this._providerManager.setSyncStatus('ERROR');
        this._snackService.open({
          msg: T.F.SYNC.S.WEB_CRYPTO_NOT_AVAILABLE,
          type: 'ERROR',
          config: { duration: 15000 },
        });
        return 'HANDLED_ERROR';
      } else if (
        error instanceof NetworkUnavailableSPError ||
        isTransientNetworkError(error)
      ) {
        // Transient + self-healing (the next sync cycle retries). SuperSync
        // maps connectivity failures to NetworkUnavailableSPError; file-based
        // providers (Dropbox/WebDAV) surface them as generic errors instead, so
        // isTransientNetworkError() catches those too (e.g. UnknownHostException,
        // "could not connect to the server") — provider-agnostic.
        //
        // Only surface a snack when the user explicitly asked to sync; for
        // automatic syncs (notably the auto-sync fired on Android resume, before
        // sockets/DNS recover from Doze) stay silent to avoid a snack that
        // flashes and vanishes on its own.
        this._providerManager.setSyncStatus('UNKNOWN_OR_CHANGED');
        if (isUserTriggered) {
          this._snackService.open({
            msg: T.F.SYNC.S.NETWORK_ERROR,
            type: 'WARNING',
          });
        }
        return 'HANDLED_ERROR';
      } else if (this._isTimeoutError(error)) {
        // Like transient network failures, a sync timeout is self-healing (the
        // next cycle retries) and its "Please try again" message only makes
        // sense for someone actively waiting. Structured native transport
        // timeouts are handled by the network branch above so status is marked
        // UNKNOWN_OR_CHANGED consistently.
        if (isUserTriggered) {
          this._snackService.open({
            msg: T.F.SYNC.S.TIMEOUT_ERROR,
            type: 'ERROR',
            config: { duration: 12000 },
            translateParams: {
              suggestion:
                'Large sync operations may take up to 90 seconds. Please try again.',
            },
          });
        }
        return 'HANDLED_ERROR';
      } else if (this._isPermissionError(error)) {
        this._snackService.open({
          msg: this._getPermissionErrorMessage(),
          type: 'ERROR',
          config: { duration: 12000 },
        });
        return 'HANDLED_ERROR';
      } else if (error instanceof SyncEpochChangedError) {
        // #9074: a destructive config change (provider/target switch,
        // encryption op) landed mid-cycle; the fenced write was abandoned
        // before it could hit the new epoch — self-healing like the target
        // case above. No snackbar; the next sync runs against current config.
        SyncLog.log(
          'SyncWrapperService: Sync epoch changed mid-cycle, abandoning stale cycle',
        );
        this._providerManager.setSyncStatus('UNKNOWN_OR_CHANGED');
        return 'HANDLED_ERROR';
      } else {
        this._providerManager.setSyncStatus('ERROR');
        const errStr = getSyncErrorStr(error);
        // A lower-level recovery path may already have shown a sticky action
        // (for example Undo after an interrupted remote-state rebuild). Snack
        // rendering is debounced, so opening the generic error here would win
        // the race and silently remove the only recovery action.
        if (!this._snackService.hasPendingPersistentAction()) {
          this._snackService.open({
            // msg: T.F.SYNC.S.UNKNOWN_ERROR,
            msg: errStr,
            type: 'ERROR',
            translateParams: {
              err: errStr,
            },
          });
        }
        return 'HANDLED_ERROR';
      }
    }
  }

  async forceUpload(triggerSource: ForceUploadTriggerSource = 'unknown'): Promise<void> {
    if (!this._c(this._translateService.instant(forceUploadConfirmKey(triggerSource)))) {
      return;
    }

    // Diagnostic: stamp the originating error/dialog so we can correlate
    // "what stuck the user" with "what they recovered with" in shared logs.
    SyncLog.log('SyncWrapperService: forceUpload called - uploading local state', {
      // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
      triggerSource,
    });

    // Block parallel syncs during force upload to prevent them from trying to
    // download/decrypt old data with a potentially different encryption key.
    // This is critical when forceUpload is triggered after password change.
    await this.runWithSyncBlocked(async () => {
      // #8309: claim the sync cycle so this flow's setLastServerSeq bookkeeping
      // and session-validation latch are isolated from the immediate-upload /
      // WS-download side channels. runWithSyncBlocked
      // has already drained any main sync and set isEncryptionOperationInProgress
      // (which the side channels honour), so the only thing that could hold the
      // guard here is a short-lived side channel; skip-and-let-the-user-retry
      // rather than block.
      if (!this._syncCycleGuard.tryBegin()) {
        SyncLog.log('Force upload skipped: another sync cycle is in progress');
        return;
      }
      try {
        // #9074: captured POST-bump (runWithSyncBlocked bumped on entry), so
        // this flow's own writes pass the fence; only a FURTHER config change
        // (e.g. provider switch mid-force-upload) aborts it. The delegate
        // fences the coordinator's provider I/O; its local writes are not
        // threaded: flag+guard exclusion covers them.
        const fenceEpoch = this._providerManager.syncEpoch;
        const rawProvider = this._providerManager.getActiveProvider();
        const syncCapableProvider = await this._wrappedProvider.getOperationSyncCapable(
          rawProvider,
          { fenceEpoch },
        );

        if (!syncCapableProvider) {
          SyncLog.warn(
            'SyncWrapperService: Cannot force upload - provider not available',
          );
          return;
        }

        await this._fieldSync.forceUpload(syncCapableProvider);
        this._providerManager.setLastSyncedProviderId(rawProvider!.id);
        this._providerManager.setSyncStatus('IN_SYNC');
        SyncLog.log('SyncWrapperService: Force upload complete');
      } catch (error) {
        if (error instanceof SyncEpochChangedError) {
          // #9074: a further destructive config change landed mid-force-upload;
          // treated exactly like the target change above.
          SyncLog.log(
            'SyncWrapperService: sync epoch changed mid-force-upload, abandoning',
          );
          this._providerManager.setSyncStatus('UNKNOWN_OR_CHANGED');
        } else if (error instanceof EncryptNoPasswordError) {
          // GHSA-9544-hjjr-fg8h: a keyless-but-encryption-enabled provider makes
          // force upload refuse to send plaintext. Route to the enter-password
          // recovery dialog like the main sync path, not a dead-end error snack —
          // otherwise "force overwrite" (offered as the lost-key recovery) loops.
          this._handleMissingPasswordDialog();
        } else {
          SyncLog.err('SyncWrapperService: Force upload failed:', error);
          this._providerManager.setSyncStatus('ERROR');
          this._snackService.open({
            msg: T.F.SYNC.S.FORCE_UPLOAD_FAILED,
            type: 'ERROR',
          });
        }
      } finally {
        this._syncCycleGuard.end();
      }
    });
  }

  async configuredAuthForSyncProviderIfNecessary(
    providerId: SyncProviderId,
    force = false,
  ): Promise<{ wasConfigured: boolean }> {
    return this._providerAuth.configureIfNecessary(providerId, force, () => this.sync());
  }

  private async _openSyncCfgDialog(): Promise<void> {
    const { DialogSyncCfgComponent } =
      await import('./dialog-sync-cfg/dialog-sync-cfg.component');
    this._matDialog.open(DialogSyncCfgComponent);
  }

  /**
   * Handles missing encryption password when receiving encrypted data.
   * Opens a simple dialog to prompt for the password, then re-syncs.
   */
  private _handleMissingPasswordDialog(): void {
    // Suppress dialog if user previously cancelled (so they can navigate to settings)
    if (this._suppressEncryptionDialogs) {
      this._providerManager.setSyncStatus('ERROR');
      return;
    }

    // Prevent multiple password dialogs from opening simultaneously
    if (this._passwordDialog) {
      return;
    }

    // Set ERROR status so sync button shows error icon
    this._providerManager.setSyncStatus('ERROR');

    // Open dialog for password entry
    this._passwordDialog = this._matDialog.open(DialogEnterEncryptionPasswordComponent, {
      width: '450px',
      disableClose: true,
    });

    firstValueFrom(this._passwordDialog.afterClosed())
      .then((result) => {
        this._passwordDialog = undefined;

        if (result?.password) {
          // Password was entered and saved — clear suppression and re-sync
          this._suppressEncryptionDialogs = false;
          this.sync();
        } else if (result?.forceOverwrite) {
          // Force overwrite succeeded; reflect synced status
          this._suppressEncryptionDialogs = false;
          this._providerManager.setSyncStatus('IN_SYNC');
        } else {
          // User cancelled — suppress future dialogs so they can navigate to settings
          this._suppressEncryptionDialogs = true;
          this._providerManager.setSyncStatus('UNKNOWN_OR_CHANGED');
        }
      })
      .catch((err) => {
        this._passwordDialog = undefined;
        SyncLog.err('Error handling missing password dialog result:', err);
      });
  }

  private _handleDecryptionError(): void {
    // Suppress dialog if user previously cancelled (so they can navigate to settings)
    if (this._suppressEncryptionDialogs) {
      this._providerManager.setSyncStatus('ERROR');
      return;
    }

    // Prevent multiple password dialogs from opening simultaneously
    if (this._passwordDialog) {
      return;
    }

    // Set ERROR status so sync button shows error icon
    this._providerManager.setSyncStatus('ERROR');

    // Show snackbar (consistent with other error handlers)
    this._snackService.open({
      msg: T.F.SYNC.S.DECRYPTION_FAILED,
      type: 'ERROR',
      config: { duration: 10000 }, // Longer duration for critical errors
    });

    // Open dialog for password correction
    this._passwordDialog = this._matDialog.open(DialogHandleDecryptErrorComponent, {
      disableClose: true,
    });

    firstValueFrom(this._passwordDialog.afterClosed())
      .then((result) => {
        this._passwordDialog = undefined;

        if (result?.isReSync) {
          this._suppressEncryptionDialogs = false;
          this.sync();
        } else {
          // User cancelled — suppress future dialogs so they can navigate to settings
          this._suppressEncryptionDialogs = true;
          this._providerManager.setSyncStatus('UNKNOWN_OR_CHANGED');
        }
      })
      .catch((err) => {
        this._passwordDialog = undefined;
        SyncLog.err('Error handling decrypt error dialog result:', err);
      });
  }

  /**
   * Offers whole-dataset replacement when automatic merging cannot proceed.
   * Unknown remote metadata forces the overwrite confirm, except in the first-sync choice.
   */
  private async _handleDataConflict(): Promise<SyncStatus | 'HANDLED_ERROR'> {
    // Signal that we're waiting for user input (prevents sync timeout)
    const stopWaiting = this._userInputWaitState.startWaiting('data-conflict');

    try {
      SyncLog.log('SyncWrapperService: Opening data conflict dialog');
      const resolution = await firstValueFrom(this._openConflictDialog$());

      const rawProvider = this._providerManager.getActiveProvider();
      const syncCapableProvider =
        await this._wrappedProvider.getOperationSyncCapable(rawProvider);

      if (!syncCapableProvider) {
        SyncLog.err(
          'SyncWrapperService: Cannot resolve conflict - provider not available',
        );
        return 'HANDLED_ERROR';
      }

      if (resolution === 'USE_LOCAL') {
        SyncLog.log(
          'SyncWrapperService: User chose USE_LOCAL - uploading local state to overwrite remote',
        );
        await this._fieldSync.forceUpload(syncCapableProvider);
      } else if (resolution === 'USE_REMOTE') {
        SyncLog.log('SyncWrapperService: User chose USE_REMOTE');
        await this._fieldSync.forceDownload(syncCapableProvider);
      } else {
        this._snackService.open({
          msg: T.F.SYNC.S.LOCAL_DATA_REPLACE_CANCELLED,
        });
        return 'HANDLED_ERROR';
      }
      // Both sides are equal now, so the next sync is no provider switch (#12690).
      this._providerManager.setLastSyncedProviderId(rawProvider!.id);
      this._providerManager.setSyncStatus('IN_SYNC');
      return SyncStatus.InSync;
    } catch (resolutionError) {
      // GHSA-9544-hjjr-fg8h: USE_LOCAL force-uploads, which refuses to send
      // plaintext when the key is missing. Route to the enter-password recovery
      // dialog instead of a dead-end error snack (mirrors the main sync path).
      if (resolutionError instanceof EncryptNoPasswordError) {
        this._handleMissingPasswordDialog();
        return 'HANDLED_ERROR';
      }
      SyncLog.err(
        'SyncWrapperService: Error during conflict resolution:',
        resolutionError,
      );
      this._providerManager.setSyncStatus('ERROR');
      this._snackService.open({
        msg: getSyncErrorStr(resolutionError),
        type: 'ERROR',
      });
      return 'HANDLED_ERROR';
    } finally {
      stopWaiting();
    }
  }

  private _c(str: string): boolean {
    return confirmDialog(this._translateService.instant(str));
  }

  private _isPermissionError(error: unknown): boolean {
    const errStr = String(error);
    return /EROFS|EACCES|EPERM|read-only file system|permission denied/i.test(errStr);
  }

  private _isTimeoutError(error: unknown): boolean {
    const errStr = String(error).toLowerCase();
    // Bound '504' to word boundaries: an HTTP 504 status ("http 504 gateway
    // timeout", "status 504") still matches, but a '504' buried inside a longer
    // token — e.g. a uuidv7 op id like '01920504-…' in an OperationIntegrityError
    // message — must NOT be read as a gateway timeout and misclassify an unrelated
    // error. (The OperationIntegrityError branch is also ordered above this guard;
    // this hardening removes the footgun for any other error type too.)
    // No separate 'gateway timeout' check: includes('timeout') already covers it.
    return errStr.includes('timeout') || /\b504\b/.test(errStr);
  }

  private _getPermissionErrorMessage(): string {
    if (IS_ELECTRON && window.ea?.isFlatpak?.()) {
      return T.F.SYNC.S.ERROR_PERMISSION_FLATPAK;
    }
    if (IS_ELECTRON && window.ea?.isSnap?.()) {
      return T.F.SYNC.S.ERROR_PERMISSION_SNAP;
    }
    return T.F.SYNC.S.ERROR_PERMISSION;
  }

  private lastConflictDialog?: MatDialogRef<
    DialogSyncConflictComponent,
    DialogConflictResolutionResult
  >;

  /**
   * Reference to any open password-related dialog (enter password or decrypt error).
   * Used to prevent multiple simultaneous password dialogs from opening.
   * Uses Record<string, unknown> because dialog components are dynamically imported.
   */

  private _passwordDialog?: MatDialogRef<any, Record<string, unknown>>;

  /**
   * Called by the sync config dialog immediately after (re)enabling SuperSync from
   * a disabled state, so the setup encryption modal fires once for that setup sync.
   */
  markPromptEncryptionAfterSetupSync(): void {
    this._encryptionPrompt.markPromptAfterSetupSync();
  }

  private _promptSuperSyncEncryptionIfNeeded(): Promise<void> {
    return this._encryptionPrompt.promptIfNeeded({
      getProviderId: () => firstValueFrom(this.syncProviderId$),
      onEncryptionEnabled: () => this.sync(),
    });
  }

  private _openConflictDialog$(): Observable<DialogConflictResolutionResult | undefined> {
    if (this.lastConflictDialog) {
      this.lastConflictDialog.close();
    }
    this.lastConflictDialog = this._matDialog.open(DialogSyncConflictComponent, {
      restoreFocus: true,
      disableClose: true,
    });
    // Programmatic close emits undefined: forward cancellation instead of
    // making firstValueFrom throw EmptyError (#7339).
    return this.lastConflictDialog.afterClosed();
  }
}

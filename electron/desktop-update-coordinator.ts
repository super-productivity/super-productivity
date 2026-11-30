import {
  canCheckDesktopUpdates,
  DesktopUpdateCapability,
  DesktopUpdateState,
  EMPTY_DESKTOP_UPDATE_STATE,
} from './shared-with-frontend/desktop-update.model';

const DAY = 24 * 60 * 60 * 1000;
const INITIAL_DELAY = 60 * 1000;
const FAILURE_BACKOFF = 60 * 60 * 1000;

export interface DesktopUpdatePreferences {
  isAutomaticCheckEnabled?: boolean;
  lastAttemptAt?: number;
}

interface CoordinatorDeps {
  capability: DesktopUpdateCapability;
  currentVersion: string;
  loadPreferences: () => Promise<unknown>;
  savePreferences: (preferences: DesktopUpdatePreferences) => Promise<void>;
  // This boundary fetches only the fixed public latest-release endpoint.
  fetchLatest: (signal: AbortSignal) => Promise<unknown>;
  onState: (state: DesktopUpdateState) => void;
  now?: () => number;
  schedule?: (callback: () => void, delay: number) => () => void;
  random?: () => number;
}

const parseStableRelease = (release: unknown): string => {
  if (!release || typeof release !== 'object') throw new Error('INVALID_RELEASE');
  const { tag_name: tag, draft, prerelease } = release as Record<string, unknown>;
  if (
    typeof tag !== 'string' ||
    !/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag) ||
    draft === true ||
    prerelease === true ||
    tag
      .replace(/^v/, '')
      .split('.')
      .some((part) => !Number.isSafeInteger(Number(part)))
  ) {
    throw new Error('INVALID_RELEASE');
  }
  return tag;
};

const isNewerStableRelease = (candidate: string, current: string): boolean => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    current,
  );
  if (!match) throw new Error('INVALID_CURRENT_VERSION');
  const next = candidate.replace(/^v/, '').split('.').map(Number);
  const previous = match.slice(1, 4).map(Number);
  for (let i = 0; i < 3; i++) {
    if (next[i] !== previous[i]) return next[i] > previous[i];
  }
  return !!match[4];
};

/** Sole desktop check scheduler. It never reads synced application configuration. */
export class DesktopUpdateCoordinator {
  private _state: DesktopUpdateState;
  private _lastAttemptAt = 0;
  private _cancelTimer: (() => void) | undefined;
  private _inFlight: Promise<DesktopUpdateState> | undefined;
  private _request: AbortController | undefined;
  private _isBackgroundRequest = false;
  private _isUserTriggeredForCheck = false;
  private _hasRevokedConsent = false;
  private _retryAt = 0;
  private _epoch = 0;
  private _isDisposed = false;
  private _initialization: Promise<void> | undefined;
  private _policyWrites: Promise<unknown> = Promise.resolve();
  private readonly _now: () => number;
  private readonly _schedule: NonNullable<CoordinatorDeps['schedule']>;

  constructor(private readonly _deps: CoordinatorDeps) {
    this._state = { ...EMPTY_DESKTOP_UPDATE_STATE, capability: _deps.capability };
    this._now = _deps.now ?? Date.now;
    this._schedule =
      _deps.schedule ??
      ((callback, delay) => {
        const timer = setTimeout(callback, delay);
        return () => clearTimeout(timer);
      });
  }

  getState(): DesktopUpdateState {
    return { ...this._state };
  }

  init(): Promise<void> {
    return (this._initialization ??= this._initialize());
  }

  private async _initialize(): Promise<void> {
    let preferences: unknown;
    try {
      preferences = await this._deps.loadPreferences();
    } catch {
      // Missing/unreadable local consent never grants permission.
    }
    if (this._isDisposed) return;
    if (preferences && typeof preferences === 'object') {
      const stored = preferences as DesktopUpdatePreferences;
      this._state.isAutomaticCheckEnabled =
        !this._hasRevokedConsent &&
        canCheckDesktopUpdates(this._state.capability) &&
        stored.isAutomaticCheckEnabled === true;
      if (
        typeof stored.lastAttemptAt === 'number' &&
        Number.isFinite(stored.lastAttemptAt) &&
        stored.lastAttemptAt > 0 &&
        stored.lastAttemptAt <= this._now()
      ) {
        this._lastAttemptAt = stored.lastAttemptAt;
      }
    }
    this._publish({});
    this._scheduleNext();
  }

  setAutomaticChecks(isEnabled: boolean): Promise<DesktopUpdateState> {
    if (typeof isEnabled !== 'boolean') return Promise.reject(new Error('INVALID_INPUT'));
    // Revoke immediately, even while an earlier enable/save is in flight.
    if (!isEnabled) this._revoke();
    const epoch = this._epoch;
    const write = this._policyWrites
      .catch(() => undefined)
      .then(async () => {
        await this.init();
        if (this._isDisposed || !canCheckDesktopUpdates(this._state.capability)) {
          throw new Error('UPDATES_UNAVAILABLE');
        }
        // A newer opt-out must win over a queued or currently-saving enable.
        if (isEnabled && epoch !== this._epoch) return this.getState();
        await this._deps.savePreferences({
          isAutomaticCheckEnabled: isEnabled,
          lastAttemptAt: this._lastAttemptAt,
        });
        if (this._isDisposed || (isEnabled && epoch !== this._epoch))
          return this.getState();
        this._publish({ isAutomaticCheckEnabled: isEnabled });
        this._scheduleNext();
        return this.getState();
      });
    this._policyWrites = write;
    return write;
  }

  async check(isUserTriggered = false): Promise<DesktopUpdateState> {
    await this.init();
    if (this._isDisposed || !canCheckDesktopUpdates(this._state.capability)) {
      return this.getState();
    }
    if (!isUserTriggered && !this._state.isAutomaticCheckEnabled) return this.getState();
    if (this._inFlight) {
      this._isUserTriggeredForCheck ||= isUserTriggered;
      return this._inFlight;
    }
    if (this._now() < this._retryAt) {
      if (isUserTriggered)
        this._publish({
          status: 'error',
          isUserTriggered,
          resultId: this._state.resultId + 1,
        });
      return this.getState();
    }
    this._isUserTriggeredForCheck = isUserTriggered;
    this._cancelTimer?.();
    this._cancelTimer = undefined;
    const epoch = this._epoch;
    this._isBackgroundRequest = !isUserTriggered;
    const request = new AbortController();
    this._request = request;
    this._inFlight = this._runCheck(request, epoch, isUserTriggered).finally(() => {
      this._inFlight = undefined;
      this._request = undefined;
      this._scheduleNext();
    });
    return this._inFlight;
  }

  private async _runCheck(
    request: AbortController,
    epoch: number,
    isUserTriggered: boolean,
  ): Promise<DesktopUpdateState> {
    this._lastAttemptAt = this._now();
    this._publish({ status: 'checking', version: undefined, isUserTriggered });
    try {
      // Serialize timestamp writes with consent writes: a stale timestamp must
      // never restore an earlier true preference after the user opted out.
      const save = this._policyWrites
        .catch(() => undefined)
        .then(() =>
          this._deps.savePreferences({
            isAutomaticCheckEnabled: this._state.isAutomaticCheckEnabled,
            lastAttemptAt: this._lastAttemptAt,
          }),
        );
      this._policyWrites = save;
      await save;
      if (this._isStale(request, epoch, isUserTriggered)) return this.getState();
      const release = parseStableRelease(await this._deps.fetchLatest(request.signal));
      if (this._isStale(request, epoch, isUserTriggered)) return this.getState();
      this._publish({
        status: isNewerStableRelease(release, this._deps.currentVersion)
          ? 'available'
          : 'upToDate',
        version: release,
        resultId: this._state.resultId + 1,
        isUserTriggered: this._isUserTriggeredForCheck,
      });
      this._retryAt = 0;
    } catch {
      if (!this._isStale(request, epoch, isUserTriggered)) {
        this._retryAt = this._now() + FAILURE_BACKOFF;
        this._publish({
          status: 'error',
          resultId: this._state.resultId + 1,
          isUserTriggered: this._isUserTriggeredForCheck,
        });
      }
    }
    return this.getState();
  }

  private _isStale(
    request: AbortController,
    epoch: number,
    isUserTriggered: boolean,
  ): boolean {
    return (
      this._isDisposed ||
      request.signal.aborted ||
      (!isUserTriggered && epoch !== this._epoch)
    );
  }

  private _revoke(): void {
    this._hasRevokedConsent = true;
    this._epoch++;
    this._cancelTimer?.();
    this._cancelTimer = undefined;
    if (this._isBackgroundRequest) this._request?.abort();
    this._publish({
      isAutomaticCheckEnabled: false,
      ...(!this._isBackgroundRequest
        ? {}
        : { status: 'idle' as const, version: undefined }),
    });
  }

  private _scheduleNext(): void {
    this._cancelTimer?.();
    this._cancelTimer = undefined;
    if (this._isDisposed || !this._state.isAutomaticCheckEnabled || this._inFlight)
      return;
    const jitter = Math.floor((this._deps.random ?? Math.random)() * INITIAL_DELAY);
    const delay =
      Math.max(INITIAL_DELAY, this._lastAttemptAt + DAY - this._now()) + jitter;
    this._cancelTimer = this._schedule(() => {
      void this.check();
    }, delay);
  }

  private _publish(patch: Partial<DesktopUpdateState>): void {
    this._state = { ...this._state, ...patch, revision: this._state.revision + 1 };
    if (!this._isDisposed) this._deps.onState(this.getState());
  }

  dispose(): void {
    this._isDisposed = true;
    this._cancelTimer?.();
    this._cancelTimer = undefined;
    this._request?.abort();
  }
}

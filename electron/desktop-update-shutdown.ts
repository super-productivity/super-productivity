type InstallStatus = 'ready' | 'nativeHandoffPending' | 'nativeHandoffUncertain';

interface ShutdownDeps {
  createToken: () => string;
  sendPrepare: (token: string) => void;
  destroyWriters: () => void;
  install: () => void;
  onStatus: (status: InstallStatus) => void;
  onPreparationFailed: () => void;
  recoverInFreshProcess: () => void;
  schedule?: (callback: () => void, delay: number) => () => void;
}

/**
 * One irreversible handoff. The final renderer ACK is synchronous IPC sent
 * inside the drained operation-log lock: the renderer cannot run another task,
 * plugin, remote replay or timer callback before main destroys it. Native
 * installation starts only AFTER destruction, never after an asynchronous ACK
 * that would leave a mutation gap. A failed/late MacUpdater native handoff can
 * therefore never return to an editable document in this process.
 */
export class DesktopUpdateShutdown {
  private _phase: 'waitingHolds' | 'awaitingCommit' | 'handoff' | undefined;
  private _token: string | undefined;
  private _canceledClose = false;
  private _cancelTimer: (() => void) | undefined;
  private _isUncertain = false;
  private readonly _schedule: NonNullable<ShutdownDeps['schedule']>;

  constructor(private readonly _deps: ShutdownDeps) {
    this._schedule =
      _deps.schedule ??
      ((callback, delay) => {
        const timer = setTimeout(callback, delay);
        return () => clearTimeout(timer);
      });
  }

  begin(): boolean {
    if (this._phase) return false;
    this._canceledClose = false;
    this._token = this._deps.createToken();
    this._phase = 'waitingHolds';
    this._cancelTimer = this._schedule(() => this.failPreparation(), 120_000);
    return true;
  }

  /** An explicit new ordinary close supersedes a previously canceled close. */
  beforeNewClose(): void {
    if (!this._phase) this._canceledClose = false;
  }

  /** Called at both final exits of the existing before-close hold protocol. */
  interceptFinalClose(): boolean {
    if (this._canceledClose) {
      this._canceledClose = false;
      return true;
    }
    if (!this._phase) return false;
    if (this._phase === 'waitingHolds') {
      this._phase = 'awaitingCommit';
      this._deps.sendPrepare(this._token!);
    }
    return true;
  }

  cancel(): boolean {
    if (!this._phase || this._phase === 'handoff') return false;
    this._canceledClose = this._phase === 'waitingHolds';
    this._phase = undefined;
    this._token = undefined;
    this._cancelTimer?.();
    this._deps.onStatus('ready');
    return true;
  }

  failPreparation(token?: string): void {
    if (token !== undefined && token !== this._token) return;
    if (this.cancel()) this._deps.onPreparationFailed();
  }

  commit(token: string): boolean {
    if (this._phase !== 'awaitingCommit' || token !== this._token) return false;
    this._phase = 'handoff'; // Irreversible, including destruction failure.
    this._cancelTimer?.();
    try {
      this._deps.destroyWriters();
    } catch {
      // Never reply to/unblock a still-live renderer after entering handoff.
      // Main keeps it blocked in synchronous IPC until fresh-process recovery.
      this.nativeError();
      return true;
    }
    if (this._isUncertain) return true;
    this._deps.onStatus('nativeHandoffPending');
    this._cancelTimer = this._schedule(() => this.nativeError(), 120_000);
    this._schedule(() => {
      try {
        this._deps.install();
      } catch {
        this.nativeError();
      }
    }, 0);
    return true;
  }

  nativeError(): void {
    if (this._phase !== 'handoff' || this._isUncertain) return;
    this._isUncertain = true;
    this._cancelTimer?.();
    this._deps.onStatus('nativeHandoffUncertain');
    this._deps.recoverInFreshProcess();
  }
}

// Registered by IPC once. These narrow hooks avoid a main-window/IPC import
// cycle and keep ordinary quit behavior unchanged when no update is pending.
let activeShutdown: DesktopUpdateShutdown | undefined;
export const registerDesktopUpdateShutdown = (shutdown: DesktopUpdateShutdown): void => {
  activeShutdown = shutdown;
};
export const interceptDesktopUpdateClose = (): boolean =>
  activeShutdown?.interceptFinalClose() ?? false;
export const beforeDesktopUpdateClose = (): void => activeShutdown?.beforeNewClose();

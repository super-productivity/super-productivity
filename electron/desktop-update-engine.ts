import { autoUpdater, AppUpdater, CancellationToken } from 'electron-updater';
import { configureUpdateEngine } from './update-engine';

/** Main-only adapter. No renderer-controlled feed, path, header or credentials. */
export class DesktopUpdateEngine {
  private _updater: AppUpdater | undefined;
  private _checkedVersion: string | undefined;

  constructor(private readonly _onNativeError: () => void) {}

  private _get(): AppUpdater {
    if (this._updater) return this._updater;
    const updater = autoUpdater;
    configureUpdateEngine(updater);
    updater.setFeedURL({
      provider: 'github',
      owner: 'super-productivity',
      repo: 'super-productivity',
      private: false,
      releaseType: 'release',
    });
    // EventEmitter errors must always be consumed. Never log raw engine errors:
    // their messages can include local paths, signed URLs and request headers.
    updater.on('error', () => this._onNativeError());
    this._updater = updater;
    return updater;
  }

  async check(signal: AbortSignal): Promise<unknown> {
    this._checkedVersion = undefined;
    if (signal.aborted) throw new Error('UPDATE_CANCELED');
    const updater = this._get();
    const result = await updater.checkForUpdates();
    if (signal.aborted || !result) throw new Error('UPDATE_CANCELED');
    // Version comparison alone cannot override upstream OS support/admission.
    // Upstream can retain an earlier download descriptor after rejecting a newer
    // release; leave our download admission invalidated in that case.
    if (!result.isUpdateAvailable) return { tag_name: updater.currentVersion.version };
    this._checkedVersion = result.updateInfo.version;
    return { tag_name: result.updateInfo.version };
  }

  async download(
    signal: AbortSignal,
    onProgress: (percent: number) => void,
  ): Promise<void> {
    if (signal.aborted || !this._checkedVersion) throw new Error('UPDATE_CANCELED');
    const updater = this._get();
    const token = new CancellationToken();
    const cancel = (): void => token.cancel();
    const progress = ({ percent }: { percent: number }): void => onProgress(percent);
    signal.addEventListener('abort', cancel, { once: true });
    updater.on('download-progress', progress);
    try {
      const files = await updater.downloadUpdate(token);
      if (signal.aborted || files.length === 0) throw new Error('UPDATE_CANCELED');
      // Cache reuse still goes through the engine's checksum/signature pipeline.
      // Native macOS readiness is *not* implied by this resolved ZIP download.
    } finally {
      signal.removeEventListener('abort', cancel);
      updater.removeListener('download-progress', progress);
    }
  }

  install(): void {
    // This is deliberately non-awaitable (especially MacUpdater). The caller
    // must already have irreversibly destroyed every application data writer.
    if (!this._updater) throw new Error('UPDATE_NOT_READY');
    this._updater.quitAndInstall(true, true);
  }
}

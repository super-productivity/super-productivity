// This file is pulled into the frontend TS program (via src/app/core/window-ea.d.ts).
// That program sets `types: []`, so it has no ambient Node globals of its own and
// relied on the now-removed `import { IpcRendererEvent } from 'electron'` here to
// transitively supply them. Several frontend/shared modules still probe Node globals
// guarded at runtime (get-dist-channel's `process`/`NodeJS`,
// create-task-placeholder's `NodeJS.Timeout`),
// so re-expose them explicitly instead of by accident.
/// <reference types="node" />
import {
  GlobalConfigState,
  TakeABreakConfig,
  TaskWidgetConfig,
} from '../src/app/features/config/global-config.model';
import { KeyboardConfig } from './shared-with-frontend/keyboard-config.model';
import { Task } from '../src/app/features/tasks/task.model';
import { LocalBackupMeta } from '../src/app/imex/local-backup/local-backup.model';
import { PluginNodeExecutionElectronApi } from './shared-with-frontend/plugin-node-execution.model';
import type {
  PluginBinaryFileRequest,
  PluginBinaryFileResult,
} from '../packages/plugin-api/src/types';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
  LocalRestApiState,
} from './shared-with-frontend/local-rest-api.model';
import { ElectronDistChannel } from './shared-with-frontend/get-dist-channel';
import { CertTrustElectronApi } from './shared-with-frontend/cert-trust-hosts';
import {
  AssistantAccessCredentialResult,
  AssistantAccessScope,
  AssistantAccessState,
} from './shared-with-frontend/assistant-access.model';
import { JiraElectronApi } from './shared-with-frontend/jira-request.model';

export interface ElectronAPI {
  on(channel: string, listener: (...args: unknown[]) => void): void;

  // SYNC
  // ----
  getDistChannel(): ElectronDistChannel | null;

  // INVOKE
  // ------
  getUserDataPath(): Promise<string>;

  getBackupPath(): Promise<string>;

  checkBackupAvailable(): Promise<false | LocalBackupMeta>;

  /** All automatic backup files, newest first. */
  listBackups(): Promise<LocalBackupMeta[]>;

  loadBackupData(backupPath: string): Promise<string>;

  fileSyncSave(args: {
    relativePath: string;
    localRev: string | null;
    dataStr: string;
  }): Promise<string | Error>;

  fileSyncLoad(args: {
    relativePath: string;
    localRev: string | null;
  }): Promise<{ rev: string; dataStr: string | undefined } | Error>;

  fileSyncRemove(args: { relativePath: string }): Promise<unknown | Error>;

  checkDirExists(args: { relativePath?: string }): Promise<true | Error>;

  /**
   * Opens the native folder picker for the sync folder. Prepare-only (#9075):
   * the pick is held main-side as a pending candidate and does NOT become the
   * live sync target until `commitPickedDirectory()` (settings Save).
   * Resolves to:
   * - `string`: the canonicalized candidate folder path (display only)
   * - `undefined`: the user cancelled the picker
   * - `Error`: the pick succeeded but main could not canonicalize/validate it
   *   (e.g. the folder was deleted right after picking, EACCES, or the
   *   folder lives inside the app's private dir). No candidate is stored in
   *   this case; the renderer must treat it as a failure, not a picked path.
   */
  pickDirectory(): Promise<string | Error | undefined>;

  /**
   * Persists the pending picked folder (see `pickDirectory`) as the live sync
   * target. Call from settings Save only. Resolves to:
   * - `{ path, isChanged }`: committed; `isChanged` is false when the user
   *   re-picked the folder that was already configured (callers must skip
   *   target-change invalidation in that case)
   * - `null`: no pending candidate (routine save without a pick) — a no-op
   * - `Error`: validation/persistence failed (e.g. folder deleted between
   *   pick and Save). The candidate is kept so a retry fails loudly instead
   *   of silently saving without the folder change.
   */
  commitPickedDirectory(): Promise<{ path: string; isChanged: boolean } | null | Error>;

  /**
   * Drops the pending picked folder without touching the live sync target.
   * Call when the settings UI closes without a save. No-op if nothing is
   * pending.
   */
  discardPickedDirectory(): Promise<void>;

  /**
   * Returns the main-owned sync folder path for display, or null if not yet
   * configured. The renderer must not pass this value back to file-sync IPCs
   * — those take only the relative path; main resolves against its own copy.
   */
  getSyncFolderPath(): Promise<string | null>;

  showOpenDialog(options: {
    properties: string[];
    title?: string;
    defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
  }): Promise<string[] | undefined>;

  /**
   * Open the native image picker, copy the chosen file into the main-owned
   * cache, and return an opaque id. The renderer never holds the absolute
   * path. Returns null when the user cancels and a safe Error when the picked
   * file fails validation/import. Old cached images are not deleted here,
   * because the surrounding config save may still fail or be cancelled.
   */
  imagePickAndImport(): Promise<{ id: string; mimeType: string } | null | Error>;

  /**
   * Resolve a cached image id to a `data:` URL the renderer can use as a
   * CSS background. Returns null when the id is unknown or the file
   * disappeared.
   */
  imageCacheGetDataUrl(id: string): Promise<string | null>;

  // checkDirExists(dirPath: string): Promise<true | Error>;

  // STANDARD
  // --------
  setZoomFactor(zoomFactor: number): void;

  getZoomFactor(): number;

  openPath(path: string): void;

  openExternalUrl(url: string): void;

  saveFileDialog(
    filename: string,
    data: string,
  ): Promise<{ success: boolean; path?: string }>;

  saveBinaryFile(request: PluginBinaryFileRequest): Promise<PluginBinaryFileResult>;

  shareNative(payload: {
    text?: string;
    url?: string;
    title?: string;
    files?: string[];
  }): Promise<{ success: boolean; error?: string }>;

  isLinux(): boolean;

  isGnomeDesktop(): boolean;

  isGnomeWayland(): boolean;

  isMacOS(): boolean;

  isAppleSilicon(): boolean;

  isSnap(): boolean;

  isFlatpak(): boolean;

  // CLIPBOARD IMAGES
  // ----------------
  saveClipboardImage(
    basePath: string,
    fileName: string,
    base64Data: string,
    mimeType: string,
  ): Promise<string>;

  loadClipboardImage(
    basePath: string,
    imageId: string,
  ): Promise<{ base64: string; mimeType: string } | null>;

  deleteClipboardImage(basePath: string, imageId: string): Promise<boolean>;

  listClipboardImages(
    basePath: string,
  ): Promise<{ id: string; mimeType: string; createdAt: number; size: number }[]>;

  getClipboardImagePath(basePath: string, imageId: string): Promise<string | null>;

  getClipboardFilePaths(): Promise<string[]>;
  copyClipboardImageFile(
    basePath: string,
    filePath: string,
  ): Promise<{
    id: string;
    mimeType: string;
    size: number;
    createdAt: number;
  } | null>;

  readClipboardImage(basePath: string): Promise<{
    id: string;
    mimeType: string;
    size: number;
    createdAt: number;
  } | null>;

  getPathForFile(file: File): string | null;

  // SEND
  // ----
  reloadMainWin(): void;

  openDevTools(): void;

  showEmojiPanel(): void;

  relaunch(): void;

  exit(exitCode: number): void;

  shutdownNow(): void;

  flashFrame(): void;

  showOrFocus(opts?: { isReminder?: boolean }): void;

  lockScreen(): void;

  informAboutAppReady(): void;

  scheduleRegisterBeforeClose(id: string): void;

  unscheduleRegisterBeforeClose(id: string): void;

  setDoneRegisterBeforeClose(id: string): void;

  cancelBeforeClose(): void;

  setProgressBar(args: {
    progress: number;
    progressBarMode: 'normal' | 'paused' | 'none';
  }): void;
  setDueTaskBadge(count: number, iconDataUrl?: string): void;

  sendAppSettingsToElectron(globalCfg: GlobalConfigState): void;

  sendSettingsUpdate(globalCfg: GlobalConfigState): void;

  // This device's OS login item (#5572). Both resolve to what the OS reports, and
  // to false on builds without login item support.
  getOpenAtLogin(): Promise<boolean>;

  setOpenAtLogin(isOpenAtLogin: boolean): Promise<boolean>;

  /** Whether this build can install an update itself (Windows installer, one user). */
  isSelfUpdateSupported(): Promise<boolean>;

  /** Resolves to the version that is ready to install, or null if it failed. */
  downloadUpdate(): Promise<string | null>;

  /** Quits, installs and reopens. False if there is no downloaded update. */
  installUpdate(): Promise<boolean>;

  updateTaskWidgetSettings(cfg: TaskWidgetConfig): void;

  updateTitleBarDarkMode(isDarkMode: boolean): void;

  registerGlobalShortcuts(keyboardConfig: KeyboardConfig): void;

  showFullScreenBlocker(args: { msg?: string; takeABreakCfg: TakeABreakConfig }): void;

  /** `data` is the snapshot as JSON, serialized in the renderer. */
  backupAppData(args: { data: string; maxBackupFiles?: number | null }): Promise<void>;

  updateCurrentTask(
    task: Task | null,
    isPomodoroEnabled: boolean,
    currentPomodoroSessionTime: number,
    isFocusModeEnabled: boolean,
    currentFocusSessionTime: number,
    focusModeMode: string,
    focusTimerProgress: number | undefined,
    isFocusTimerRunning: boolean,
  );

  updateTodayTasks(
    tasks: { id: string; title: string; timeEstimate: number; timeSpent: number }[],
  ): void;

  onSwitchTask(listener: (taskId: string) => void): void;

  consumeJiraApi(): JiraElectronApi | null;

  consumeCertTrustApi(): CertTrustElectronApi | null;

  consumePluginNodeExecutionApi(): PluginNodeExecutionElectronApi | null;

  // Plugin OAuth
  pluginOAuthPrepare(port?: number): Promise<{ port: number }>;
  pluginOAuthStart(url: string): void;
  onPluginOAuthCb(
    listener: (data: { code?: string; error?: string; state?: string }) => void,
  ): void;

  onLocalRestApiRequest(listener: (payload: LocalRestApiRequestPayload) => void): void;
  sendLocalRestApiResponse(payload: LocalRestApiResponsePayload): void;
  getLocalRestApiToken(): Promise<string>;
  regenerateLocalRestApiToken(): Promise<string>;
  getLocalRestApiState(): Promise<LocalRestApiState>;
  setLocalRestApiEnabled(isEnabled: boolean): Promise<LocalRestApiState>;
  getAssistantAccessState(): Promise<AssistantAccessState>;
  setAssistantAccessEnabled(isEnabled: boolean): Promise<AssistantAccessState>;
  setAssistantAccessScopes(scopes: AssistantAccessScope[]): Promise<AssistantAccessState>;
  rotateAssistantAccessCredential(): Promise<AssistantAccessCredentialResult>;
}

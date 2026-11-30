import {
  app,
  autoUpdater as nativeUpdater,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  net,
  IpcMainInvokeEvent,
  IpcMainEvent,
} from 'electron';
import { randomUUID } from 'node:crypto';
import { DesktopUpdateCoordinator } from './desktop-update-coordinator';
import { DesktopUpdateEngine } from './desktop-update-engine';
import {
  DesktopUpdateShutdown,
  registerDesktopUpdateShutdown,
} from './desktop-update-shutdown';
import { closeWinAndQuit, getWin, resetDesktopUpdateCloseAttempt } from './main-window';
import { destroyTaskWidget } from './task-widget/task-widget';
import { getDistChannel } from './shared-with-frontend/get-dist-channel';
import { IPC } from './shared-with-frontend/ipc-events.const';
import { SimpleStoreKey } from './shared-with-frontend/simple-store.const';
import { loadSimpleStoreAll, saveSimpleStore } from './simple-store';
import { getUpdateCapability } from './update-eligibility';
import { hasDesktopInstallOwnership } from './update-install-ownership';
import {
  DesktopUpdateMessages,
  loadDesktopUpdateMessages,
} from './desktop-update-messages';
import {
  allowDesktopUpdateNativeQuit,
  beginDesktopUpdateHandoff,
  setIsQuiting,
} from './shared-state';

const RELEASES_API_URL =
  'https://api.github.com/repos/super-productivity/super-productivity/releases/latest';
let isInitialized = false;

const assertMainWindowSender = (event: IpcMainInvokeEvent | IpcMainEvent): void => {
  const win = getWin();
  if (
    win.isDestroyed() ||
    event.sender !== win.webContents ||
    event.senderFrame !== win.webContents.mainFrame
  )
    throw new Error('UPDATES_UNAUTHORIZED');
};

/** Register before ready; load device-local consent after userData is final. */
export const initDesktopUpdateIpc = (): void => {
  if (isInitialized) return;
  isInitialized = true;
  let coordinator: DesktopUpdateCoordinator | undefined;
  let isConfirming = false;
  // Loaded before a confirmed install; recovery never depends on a live renderer.
  let messages: DesktopUpdateMessages;
  const shutdown = new DesktopUpdateShutdown({
    createToken: randomUUID,
    sendPrepare: (token) => getWin().webContents.send(IPC.DESKTOP_UPDATE_PREPARE, token),
    destroyWriters: () => {
      beginDesktopUpdateHandoff();
      setIsQuiting(true);
      globalShortcut.unregisterAll();
      destroyTaskWidget();
      for (const win of BrowserWindow.getAllWindows())
        if (!win.isDestroyed()) win.destroy();
      if (BrowserWindow.getAllWindows().length) throw new Error('UPDATE_WRITERS_REMAIN');
    },
    install: () => engine.install(),
    onStatus: (status) => {
      if (status === 'ready') resetDesktopUpdateCloseAttempt();
      coordinator?.setInstallStatus(status);
    },
    onPreparationFailed: () => {
      void dialog.showMessageBox({
        type: 'warning',
        message: messages.PREPARATION_FAILED_TITLE,
        detail: messages.PREPARATION_FAILED_DETAIL,
        buttons: [messages.OK],
      });
    },
    recoverInFreshProcess: () => {
      // Never recreate a renderer or retry MacUpdater in this process. Its late
      // native callback can still quit after an error or watchdog expiration.
      void dialog
        .showMessageBox({
          type: 'error',
          message: messages.RECOVERY_TITLE,
          detail: messages.RECOVERY_DETAIL,
          buttons: [messages.RESTART_APP, messages.EXIT],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        })
        .then(({ response }) => {
          if (response === 0) app.relaunch();
          app.exit(0);
        })
        .catch(() => app.exit(1));
    },
  });
  const engine = new DesktopUpdateEngine(() => shutdown.nativeError());
  registerDesktopUpdateShutdown(shutdown);
  // BaseUpdater emulates this native event on Windows; Squirrel emits it on
  // macOS. Ordinary Cmd+Q must not short-circuit an asynchronous native handoff.
  nativeUpdater?.on('before-quit-for-update', allowDesktopUpdateNativeQuit);
  const startup = app.whenReady().then(async () => {
    const channel = getDistChannel();
    const capability = getUpdateCapability({
      channel,
      isPackaged: app.isPackaged,
      isDisabledByPolicy: process.env.SP_DISABLE_UPDATES === '1',
      hasInstallOwnership:
        process.env.SP_DISABLE_UPDATES !== '1' &&
        (await hasDesktopInstallOwnership(channel)),
    });
    coordinator = new DesktopUpdateCoordinator({
      capability,
      currentVersion: app.getVersion(),
      loadPreferences: async () =>
        (await loadSimpleStoreAll())[SimpleStoreKey.DESKTOP_UPDATES],
      savePreferences: (preferences) =>
        saveSimpleStore(SimpleStoreKey.DESKTOP_UPDATES, preferences),
      fetchLatest:
        capability === 'self-install'
          ? (signal) => engine.check(signal)
          : async (signal) => {
              const response = await net.fetch(RELEASES_API_URL, {
                signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
                headers: { Accept: 'application/vnd.github+json' },
                credentials: 'omit',
                redirect: 'error',
                cache: 'no-store',
              });
              if (!response.ok) throw new Error('UPDATE_CHECK_FAILED');
              return response.json() as Promise<unknown>;
            },
      download:
        capability === 'self-install'
          ? (signal, progress) => engine.download(signal, progress)
          : undefined,
      onState: (state) => {
        try {
          const win = getWin();
          if (!win.isDestroyed()) win.webContents.send(IPC.DESKTOP_UPDATE_STATE, state);
        } catch {
          /* Startup/handoff has no renderer; a fresh launch reads a snapshot. */
        }
      },
    });
    await coordinator.init();
    return coordinator;
  });
  app.once('will-quit', () => coordinator?.dispose());

  const noArgs = (event: IpcMainInvokeEvent, args: unknown[]): void => {
    assertMainWindowSender(event);
    if (args.length !== 0) throw new Error('UPDATES_INVALID_INPUT');
  };
  ipcMain.handle(IPC.DESKTOP_UPDATE_GET_STATE, async (event, ...args: unknown[]) => {
    noArgs(event, args);
    return (await startup).getState();
  });
  ipcMain.handle(IPC.DESKTOP_UPDATE_CHECK, async (event, ...args: unknown[]) => {
    noArgs(event, args);
    return (await startup).check(true);
  });
  ipcMain.handle(IPC.DESKTOP_UPDATE_SET_AUTOMATIC, async (event, ...args: unknown[]) => {
    assertMainWindowSender(event);
    if (
      (args.length !== 1 && args.length !== 2) ||
      typeof args[0] !== 'boolean' ||
      (args.length === 2 && args[1] !== 'checks-and-downloads')
    )
      throw new Error('UPDATES_INVALID_INPUT');
    try {
      return await (
        await startup
      ).setAutomaticChecks(args[0], args[1] === 'checks-and-downloads');
    } catch {
      throw new Error('UPDATE_PREFERENCE_SAVE_FAILED');
    }
  });
  ipcMain.handle(IPC.DESKTOP_UPDATE_DOWNLOAD, async (event, ...args: unknown[]) => {
    noArgs(event, args);
    return (await startup).download();
  });
  ipcMain.handle(IPC.DESKTOP_UPDATE_CANCEL, async (event, ...args: unknown[]) => {
    noArgs(event, args);
    const owner = await startup;
    shutdown.cancel();
    return owner.cancelDownload();
  });
  ipcMain.handle(IPC.DESKTOP_UPDATE_INSTALL, async (event, ...args: unknown[]) => {
    noArgs(event, args);
    const owner = await startup;
    if (
      isConfirming ||
      owner.getState().status !== 'ready' ||
      owner.getState().capability !== 'self-install'
    )
      return owner.getState();
    isConfirming = true;
    try {
      messages = await loadDesktopUpdateMessages(app.getLocale());
      const result = await dialog.showMessageBox(getWin(), {
        type: 'question',
        message: messages.CONFIRM_TITLE,
        detail: messages.CONFIRM_DETAIL,
        buttons: [messages.CANCEL, messages.SAVE_AND_RESTART],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      assertMainWindowSender(event);
      if (result.response === 1) {
        if (owner.hasUnpersistedPreferences())
          throw new Error('UPDATE_PREFERENCES_NOT_DURABLE');
        if (owner.beginInstall() && shutdown.begin()) closeWinAndQuit(() => app.quit());
      }
    } catch {
      throw new Error('UPDATE_INSTALL_PREPARATION_FAILED');
    } finally {
      isConfirming = false;
    }
    return owner.getState();
  });
  ipcMain.on(IPC.DESKTOP_UPDATE_COMMIT, (event, ...args: unknown[]) => {
    try {
      assertMainWindowSender(event);
      if (
        args.length === 1 &&
        typeof args[0] === 'string' &&
        coordinator &&
        !coordinator.hasUnpersistedPreferences() &&
        shutdown.commit(args[0])
      ) {
        // Intentionally NO returnValue: the trusted renderer is synchronously
        // blocked until destroyed. A reply would reopen the mutation race.
        return;
      }
    } catch {
      /* Reject untrusted/stale commits without starting an installer. */
    }
    event.returnValue = false;
  });
  ipcMain.on(IPC.DESKTOP_UPDATE_PREPARATION_FAILED, (event, ...args: unknown[]) => {
    try {
      assertMainWindowSender(event);
      if (args.length === 1 && typeof args[0] === 'string')
        shutdown.failPreparation(args[0]);
    } catch {
      /* Foreign frames cannot cancel an installation attempt. */
    }
  });
};

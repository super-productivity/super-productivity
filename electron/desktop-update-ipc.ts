import { app, ipcMain, net, IpcMainInvokeEvent } from 'electron';
import { DesktopUpdateCoordinator } from './desktop-update-coordinator';
import { getWin } from './main-window';
import { getDistChannel } from './shared-with-frontend/get-dist-channel';
import { IPC } from './shared-with-frontend/ipc-events.const';
import { SimpleStoreKey } from './shared-with-frontend/simple-store.const';
import { loadSimpleStoreAll, saveSimpleStore } from './simple-store';
import { getUpdateCapability } from './update-eligibility';

const RELEASES_API_URL =
  'https://api.github.com/repos/super-productivity/super-productivity/releases/latest';

let isInitialized = false;

const assertMainWindowSender = (event: IpcMainInvokeEvent): void => {
  const win = getWin();
  if (
    win.isDestroyed() ||
    event.sender !== win.webContents ||
    event.senderFrame !== win.webContents.mainFrame
  ) {
    throw new Error('UPDATES_UNAUTHORIZED');
  }
};

/** Register before ready, but load device-local state only after userData is final. */
export const initDesktopUpdateIpc = (): void => {
  if (isInitialized) return;
  isInitialized = true;
  let coordinator: DesktopUpdateCoordinator | undefined;
  const startup = app.whenReady().then(async () => {
    coordinator = new DesktopUpdateCoordinator({
      capability: getUpdateCapability({
        channel: getDistChannel(),
        isPackaged: app.isPackaged,
        isDisabledByPolicy: process.env.SP_DISABLE_UPDATES === '1',
      }),
      currentVersion: app.getVersion(),
      loadPreferences: async () =>
        (await loadSimpleStoreAll())[SimpleStoreKey.DESKTOP_UPDATES],
      savePreferences: (preferences) =>
        saveSimpleStore(SimpleStoreKey.DESKTOP_UPDATES, preferences),
      fetchLatest: async (signal) => {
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
      onState: (state) => {
        try {
          const win = getWin();
          if (!win.isDestroyed()) win.webContents.send(IPC.DESKTOP_UPDATE_STATE, state);
        } catch {
          // Startup/quit may have no renderer; a later renderer reads a snapshot.
        }
      },
    });
    await coordinator.init();
    return coordinator;
  });
  app.once('will-quit', () => coordinator?.dispose());

  ipcMain.handle(IPC.DESKTOP_UPDATE_GET_STATE, async (event, ...args: unknown[]) => {
    assertMainWindowSender(event);
    if (args.length !== 0) throw new Error('UPDATES_INVALID_INPUT');
    return (await startup).getState();
  });
  ipcMain.handle(IPC.DESKTOP_UPDATE_CHECK, async (event, ...args: unknown[]) => {
    assertMainWindowSender(event);
    if (args.length !== 0) throw new Error('UPDATES_INVALID_INPUT');
    return (await startup).check(true);
  });
  ipcMain.handle(IPC.DESKTOP_UPDATE_SET_AUTOMATIC, async (event, ...args: unknown[]) => {
    assertMainWindowSender(event);
    if (args.length !== 1 || typeof args[0] !== 'boolean')
      throw new Error('UPDATES_INVALID_INPUT');
    try {
      return await (await startup).setAutomaticChecks(args[0]);
    } catch {
      // Do not send filesystem details or raw engine errors across the bridge.
      throw new Error('UPDATE_PREFERENCE_SAVE_FAILED');
    }
  });
};

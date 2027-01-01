import { app, dialog, ipcMain, shell } from 'electron';
import { IPC } from '../shared-with-frontend/ipc-events.const';
import { isExternalUrlSchemeAllowed } from '../shared-with-frontend/is-external-url-allowed';
import { isOpenTaskUrl } from '../shared-with-frontend/open-task-url';
import { processProtocolUrl } from '../protocol-handler';
import { isLocalFileUrl, openLocalPath, openPathOrAllowedUrl } from '../open-url';
import { getWin } from '../main-window';
import { savePluginBinaryFile } from '../save-plugin-binary-file';

export const initSystemIpc = (): void => {
  ipcMain.handle(IPC.SAVE_BINARY_FILE_DIALOG, (_ev, request: unknown) =>
    savePluginBinaryFile(getWin(), request),
  );
  ipcMain.on(IPC.OPEN_PATH, (ev, path: string) => {
    // Enforces the guards this sink needs: reject UNC / remote file:// paths
    // (NTLM-hash leak) and schemes that are not allowlisted, and never launch an
    // executable/script.
    // FILE-type task-attachment paths are synced and thus attacker-controllable.
    // See GHSA-hr87-735w-hfq3.
    openPathOrAllowedUrl(path);
  });
  ipcMain.on(IPC.OPEN_EXTERNAL, (ev, url: string) => {
    // Defense in depth: never hand an unsafe scheme to the OS handler, even if
    // the renderer-side guard is bypassed. See GHSA-hr87-735w-hfq3.
    if (!isExternalUrlSchemeAllowed(url)) {
      return;
    }
    // A local file: URL opens reliably via openPath, not openExternal:
    // openExternal percent-encodes the path on Windows and then can't resolve
    // non-ASCII names or spaces. openLocalPath decodes it and re-applies the
    // openPath guards. See issue #8695.
    if (isLocalFileUrl(url)) {
      openLocalPath(url);
      return;
    }
    // A link to one of our own tasks is handled right here: the OS round trip
    // needs a registered handler (an AppImage often has none) and could reach
    // another installed copy of the app instead.
    if (isOpenTaskUrl(url)) {
      processProtocolUrl(url, getWin());
      return;
    }
    shell.openExternal(url);
  });

  ipcMain.on(
    IPC.SHOW_EMOJI_PANEL,
    () => app.isEmojiPanelSupported() && app.showEmojiPanel(),
  );

  ipcMain.handle(IPC.SAVE_FILE_DIALOG, async (ev, { filename, data }) => {
    const result = await dialog.showSaveDialog(getWin(), {
      defaultPath: filename,
      filters: [
        { name: 'JSON Files', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });

    if (!result.canceled && result.filePath) {
      const fs = await import('fs');
      await fs.promises.writeFile(result.filePath, data, 'utf-8');
      return { success: true, path: result.filePath };
    }
    return { success: false };
  });

  ipcMain.handle(IPC.SHARE_NATIVE, async () => {
    // Desktop platforms use the share dialog instead of native share
    // This allows for more flexibility and better UX with social media options
    return { success: false, error: 'Native share not available on desktop' };
  });
};

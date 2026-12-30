import { shell } from 'electron';
import { fileURLToPath } from 'node:url';
import {
  hasExecutableFileExtension,
  isExternalUrlSchemeAllowed,
  isPathSafeToOpen,
  isUrlShaped,
} from './shared-with-frontend/is-external-url-allowed';

/**
 * True for anything shaped like a `file:` URL. Intentionally broad: at the
 * OPEN_PATH sink no `isExternalUrlSchemeAllowed` check covers these, so this must
 * catch every `file:`-shape value and hand it to `openLocalPath`, which
 * re-validates the decoded path. (At the OPEN_EXTERNAL / navigation sinks,
 * `isExternalUrlSchemeAllowed` has already narrowed the input to a canonical
 * `file:///<path>`.) Note this is deliberately looser than that check and than
 * the renderer's `startsWith('file://')` guard — the safety comes from the
 * post-decode guards in `openLocalPath`, not from this test.
 */
export const isLocalFileUrl = (value: string): boolean => /^\s*file:/i.test(value);

/**
 * Open a local filesystem path — or a local `file:` URL — with the OS default
 * handler.
 *
 * A `file:` URL is decoded to a real filesystem path first: on Windows,
 * `shell.openExternal` hands ShellExecute a Chromium-percent-encoded URL
 * (`ü` → `%C3%BC`, space → `%20`), which then searches for a literally-named
 * folder and fails to open it. `fileURLToPath` decodes those escapes and
 * converts `/C:/…` → `C:\…`, so folders/files with non-ASCII names or spaces
 * open correctly. See issue #8695.
 *
 * Enforces the guards required at every `openPath` sink: reject UNC / remote
 * paths (they make the OS reach a remote SMB host and leak the user's NTLM
 * hash), reject other URL schemes (they start a protocol handler) and never
 * launch an executable/script. See GHSA-hr87-735w-hfq3.
 */
export const openLocalPath = (pathOrFileUrl: string): void => {
  let fsPath = pathOrFileUrl;
  if (isLocalFileUrl(pathOrFileUrl)) {
    try {
      fsPath = fileURLToPath(pathOrFileUrl.trim());
    } catch {
      // Malformed file: URL (e.g. a remote authority fileURLToPath rejects).
      return;
    }
  }
  if (
    // First: it also rejects non-string values, which the other guards rely on.
    !isPathSafeToOpen(fsPath) ||
    isUrlShaped(fsPath) ||
    hasExecutableFileExtension(fsPath)
  ) {
    return;
  }
  shell.openPath(fsPath);
};

/**
 * Open the target of a FILE attachment. Users also store app links there
 * (`zotero://`, `joplin://`, …), so an allowlisted URL goes to `openExternal`;
 * `openPath` on Windows would turn its slashes into backslashes. Everything else
 * must pass the `openLocalPath` guards.
 */
export const openPathOrAllowedUrl = (pathOrUrl: string): void => {
  if (!isLocalFileUrl(pathOrUrl) && isExternalUrlSchemeAllowed(pathOrUrl)) {
    shell.openExternal(pathOrUrl.trim());
    return;
  }
  openLocalPath(pathOrUrl);
};

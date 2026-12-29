import { IS_ELECTRON } from '../../app.constants';
import { OpLog } from '../../core/log';
import { alertDialog } from '../../util/native-dialogs';
import { detectChannel, getAppVersionStr } from '../../util/get-app-version-str';
import { IndexedDBOpenError } from '../core/errors/indexed-db-open.error';
import { buildIdbOpenErrorMessage } from './idb-open-error-message';

const RELOADED_KEY = 'IDB_OPEN_ERROR_RELOAD';

/** Says what to do when the browser's storage can't be opened. */
export const showIdbOpenError = (error: IndexedDBOpenError): void => {
  OpLog.err('IndexedDB open failed. Original error:', error.originalError);
  // Common right after a Linux session has started: once more, without asking.
  if (error.isBackingStoreError && !sessionStorage.getItem(RELOADED_KEY)) {
    sessionStorage.setItem(RELOADED_KEY, '1');
    if (IS_ELECTRON) window.ea.reloadMainWin();
    else window.location.reload();
    return;
  }
  alertDialog(
    buildIdbOpenErrorMessage(error, {
      channel: detectChannel(),
      appVersion: getAppVersionStr(),
      isIdbAvailable: typeof indexedDB !== 'undefined',
    }),
  );
};

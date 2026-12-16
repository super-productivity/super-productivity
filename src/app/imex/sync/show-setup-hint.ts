import {
  PotentialCorsError,
  WebDavNativeRequestError,
} from '../../op-log/core/errors/sync-errors';
import { T } from '../../t.const';
import type { SnackService } from '../../core/snack/snack.service';
import type { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';

/**
 * Error code the Android `WebDavHttp` plugin rejects with when the server
 * certificate is untrusted, expired or does not match the host name (#2855).
 * Must match `WebDavHttpPlugin.kt` `handleError`. iOS never emits it.
 */
export const WEBDAV_SSL_CERT_ERROR_CODE = 'SSL_CERT_ERROR';

/**
 * Shows the actionable hint for connection errors that need the user to fix
 * their server or device setup. Returns `false` for any other error.
 *
 * Both persist until the user acts, but also mimic transient failures:
 * certificate errors occur behind captive portals, and on the web a dropped
 * connection looks exactly like CORS. So they set the ERROR sync status and
 * only open the snack for a user-triggered sync instead of on every auto-sync.
 */
export const showSetupHint = (
  error: unknown,
  isUserTriggered: boolean,
  snackService: Pick<SnackService, 'open'>,
  providerManager: Pick<SyncProviderManager, 'setSyncStatus'>,
): boolean => {
  const isCertError =
    error instanceof WebDavNativeRequestError &&
    error.code === WEBDAV_SSL_CERT_ERROR_CODE;
  if (!isCertError && !(error instanceof PotentialCorsError)) {
    return false;
  }
  providerManager.setSyncStatus('ERROR');
  if (!isUserTriggered) {
    return true;
  }
  // The certificate message links the website page built from
  // docs/wiki/2.25-Sync-WebDAV-with-a-Private-Certificate-on-Android.md
  snackService.open({
    msg: isCertError
      ? T.F.SYNC.S.ERROR_UNTRUSTED_CERTIFICATE_ANDROID
      : T.F.SYNC.S.ERROR_CORS,
    type: 'ERROR',
    // a bit longer since these are long messages
    config: { duration: 12000 },
  });
  return true;
};

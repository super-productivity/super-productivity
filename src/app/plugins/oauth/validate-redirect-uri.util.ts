import {
  OAUTH_LOOPBACK_PORT_MIN,
  OAUTH_LOOPBACK_PORT_MAX,
} from '../../../../electron/shared-with-frontend/oauth-loopback.const';

export const WEB_OAUTH_CALLBACK_PATH = '/assets/oauth-callback.html';

/**
 * Path of the OAuth callback page for a document base URI: `/assets/oauth-callback.html`
 * for an app served at `/`, `/app/assets/oauth-callback.html` for the web app bundled
 * into a SuperSync server (built with `--base-href /app/`, #9400).
 */
export const getWebOAuthCallbackPath = (baseUri: string): string =>
  new URL(WEB_OAUTH_CALLBACK_PATH.slice(1), baseUri).pathname;

/**
 * Callback of a plugin that ships no Android/iOS client id of its own. Both apps register
 * it. Microsoft accepts custom schemes only as `scheme://…`, so the `scheme:/…` form that
 * Google's platform clients need (see `prepareRedirectUri`) doesn't work for them.
 */
export const NATIVE_OAUTH_REDIRECT_URI =
  'com.super-productivity.app://plugin-oauth-callback';

export interface RedirectUriPlatform {
  isElectron: boolean;
  isNative: boolean;
  /** window.location.origin — passed in for testability */
  origin: string;
  /** getWebOAuthCallbackPath(document.baseURI); defaults to WEB_OAUTH_CALLBACK_PATH */
  callbackPath?: string;
}

/**
 * Validate a plugin-supplied OAuth redirectUri for the current platform, throwing a clear
 * error on anything the transport can't actually service (so misconfigurations fail fast
 * instead of hanging on the IdP redirect).
 */
export const validateOAuthRedirectUri = (
  redirectUri: string,
  platform: RedirectUriPlatform,
): void => {
  let parsed: URL;
  try {
    parsed = new URL(redirectUri);
  } catch {
    throw new Error(`Invalid OAuth redirectUri: ${redirectUri}`);
  }

  if (platform.isElectron) {
    const port = Number(parsed.port);
    // Require 127.0.0.1 specifically (not localhost / [::1]): the loopback server binds
    // 127.0.0.1, and 'localhost' can resolve to ::1 first and miss the IPv4 listener.
    if (
      parsed.protocol !== 'http:' ||
      parsed.hostname !== '127.0.0.1' ||
      !parsed.port ||
      !Number.isInteger(port) ||
      port < OAUTH_LOOPBACK_PORT_MIN ||
      port > OAUTH_LOOPBACK_PORT_MAX
    ) {
      throw new Error(
        `OAuth redirectUri on desktop must be a loopback URI http://127.0.0.1:<port>/ with port in [${OAUTH_LOOPBACK_PORT_MIN}, ${OAUTH_LOOPBACK_PORT_MAX}]; got ${redirectUri}`,
      );
    }
    return;
  }

  if (platform.isNative) {
    if (redirectUri === NATIVE_OAUTH_REDIRECT_URI) {
      return;
    }
    // A native OAuth callback must use the app's fixed custom scheme, so a plugin-supplied
    // redirectUri override is meaningless here. Reject outright — an allowlist of one value
    // that the user can't usefully set — which also closes the incomplete-scheme-check (no
    // scheme can slip through a denylist).
    throw new Error(
      `OAuth redirectUri override is not supported on native; the app's fixed callback scheme is used. Got ${redirectUri}`,
    );
  }

  // web — must be the app's built-in OAuth callback page (the only page that resolves the
  // postMessage callback); a same-origin URI with any other path would hang until timeout.
  const callbackPath = platform.callbackPath ?? WEB_OAUTH_CALLBACK_PATH;
  if (parsed.origin !== platform.origin || parsed.pathname !== callbackPath) {
    throw new Error(
      `OAuth redirectUri on web must be ${platform.origin}${callbackPath}; got ${redirectUri}`,
    );
  }
};

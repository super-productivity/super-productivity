import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { firstValueFrom, Subject } from 'rxjs';
import { OAuthFlowConfig, OAuthTokenResult } from '@super-productivity/plugin-api';
import { generateCodeChallenge, generateCodeVerifier } from '@sp/sync-providers/pkce';
import { PluginOAuthTokens } from './plugin-oauth.model';
import { IS_ELECTRON } from '../../app.constants';
import { IS_NATIVE_PLATFORM, IS_ANDROID_NATIVE } from '../../util/is-native-platform';
import { PluginLog } from '../../core/log';
import {
  validateOAuthRedirectUri,
  getWebOAuthCallbackPath,
} from './validate-redirect-uri.util';

const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
const OAUTH_REDIRECT_TIMEOUT_MS = 5 * 60 * 1000;

const RESERVED_OAUTH_PARAMS = new Set([
  'response_type',
  'client_id',
  'redirect_uri',
  'scope',
  'code_challenge',
  'code_challenge_method',
  'state',
]);

/** The one RFC 6749 §5.2 code that proves the stored grant is dead — re-consent is the only fix. */
const TERMINAL_OAUTH_ERROR_CODE = 'invalid_grant';

/**
 * Used when a refresh response omits `expires_in` (OPTIONAL per RFC 6749 5.1,
 * and in practice usually omitted for tokens that do not expire at all).
 *
 * Guessing high is not free: refresh is driven only by `expiresAt`, never by a
 * 401, so a provider that omits `expires_in` AND issues a short-lived token
 * leaves the plugin with a dead token until this hour elapses. One hour is the
 * common provider default and no such provider has been reported; if one is,
 * refresh on 401 rather than shortening this guess for everyone.
 */
const DEFAULT_TOKEN_LIFETIME_SEC = 3600;

/** Reads the `error` code out of an RFC 6749 §5.2 error body, if there is one. */
const readOAuthErrorCode = (body: unknown): string | null => {
  if (typeof body !== 'object' || body === null) {
    return null;
  }
  const code = (body as { error?: unknown }).error;
  return typeof code === 'string' ? code : null;
};

/** The OIDC `id_token` of a token response, if it carries a usable one. */
const readIdToken = (body: { id_token?: unknown }): string | undefined =>
  typeof body.id_token === 'string' && body.id_token ? body.id_token : undefined;

/**
 * True only when the authorization server rejected the stored grant itself, i.e.
 * Google's `400 {"error":"invalid_grant"}` for a revoked or expired refresh token.
 *
 * Deliberately keyed on the error body rather than the status code: a corporate proxy
 * can answer 4xx on our behalf, and misreading that as a rejection destroys a perfectly
 * good refresh token. `invalid_client` is not terminal either — it says the app's own
 * credentials are wrong, which deleting the user's token cannot fix.
 *
 * The two outcomes are not symmetric: deleting live credentials is unrecoverable
 * without full re-consent, while keeping dead ones only costs a stale "connected"
 * state, so anything unrecognised preserves the token.
 */
const isTerminalOAuthRefreshError = (err: unknown): boolean =>
  err instanceof HttpErrorResponse &&
  readOAuthErrorCode(err.error) === TERMINAL_OAUTH_ERROR_CODE;

interface PendingRedirect {
  resolve: (code: string) => void;
  reject: (error: Error) => void;
  expectedState: string;
}

@Injectable({ providedIn: 'root' })
export class PluginOAuthService {
  private _http = inject(HttpClient);
  private _tokenStore = new Map<string, PluginOAuthTokens>();
  private _pendingRedirect: PendingRedirect | null = null;
  private _refreshPromises = new Map<string, Promise<PluginOAuthTokens | null>>();

  /** Emits the pluginId when a token refresh fails and in-memory tokens are cleared. */
  tokenInvalidated$ = new Subject<string>();

  /** Emits the pluginId after a successful refresh, so the new token can be re-persisted. */
  tokensRefreshed$ = new Subject<string>();

  async prepareRedirectUri(redirectUri?: string): Promise<string> {
    if (redirectUri) {
      this._validateRedirectUri(redirectUri);
    }

    if (IS_ELECTRON) {
      const loopbackPort = redirectUri ? Number(new URL(redirectUri).port) : undefined;
      const { port } = await window.ea.pluginOAuthPrepare(loopbackPort);
      return redirectUri || `http://127.0.0.1:${port}`;
    }
    if (redirectUri) {
      return redirectUri;
    }
    if (IS_NATIVE_PLATFORM) {
      // Google's platform clients: the scheme must match the platform's app identifier.
      // Android: applicationId from build.gradle
      // iOS: bundle ID (matches Capacitor appId)
      return IS_ANDROID_NATIVE
        ? 'com.superproductivity.superproductivity:/plugin-oauth-callback'
        : 'com.super-productivity.app:/plugin-oauth-callback';
    }
    return `${window.location.origin}${getWebOAuthCallbackPath(document.baseURI)}`;
  }

  async buildAuthUrl(
    config: OAuthFlowConfig,
    redirectUri: string,
  ): Promise<{ url: string; codeVerifier: string; state: string }> {
    this._validateHttpsUrl(config.authUrl, 'authUrl');
    this._validateHttpsUrl(config.tokenUrl, 'tokenUrl');

    const codeVerifier = generateCodeVerifier();
    const codeChallenge = await generateCodeChallenge(codeVerifier);
    const state = generateCodeVerifier();

    const filteredExtraParams: Record<string, string> = {};
    if (config.extraAuthParams) {
      for (const [key, value] of Object.entries(config.extraAuthParams)) {
        if (!RESERVED_OAUTH_PARAMS.has(key)) {
          filteredExtraParams[key] = value;
        }
      }
    }

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: config.clientId,
      redirect_uri: redirectUri,
      scope: config.scopes.join(' '),
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      ...filteredExtraParams,
    });

    return {
      url: `${config.authUrl}?${params.toString()}`,
      codeVerifier,
      state,
    };
  }

  validateOAuthConfig(config: OAuthFlowConfig): void {
    this._validateHttpsUrl(config.authUrl, 'authUrl');
    this._validateHttpsUrl(config.tokenUrl, 'tokenUrl');
  }

  private _validateRedirectUri(redirectUri: string): void {
    validateOAuthRedirectUri(redirectUri, {
      isElectron: IS_ELECTRON,
      isNative: IS_NATIVE_PLATFORM,
      origin: window.location.origin,
      callbackPath: getWebOAuthCallbackPath(document.baseURI),
    });
  }

  private _validateHttpsUrl(url: string, label: string): void {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        throw new Error(`OAuth ${label} must use HTTPS, got ${parsed.protocol}`);
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('OAuth ')) {
        throw e;
      }
      throw new Error(`Invalid OAuth ${label}: ${(e as Error).message}`);
    }
  }

  async exchangeCodeForTokens(opts: {
    tokenUrl: string;
    clientId: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
    clientSecret?: string;
  }): Promise<OAuthTokenResult> {
    const params: Record<string, string> = {
      grant_type: 'authorization_code',
      client_id: opts.clientId,
      code: opts.code,
      code_verifier: opts.codeVerifier,
      redirect_uri: opts.redirectUri,
    };
    if (opts.clientSecret) {
      params['client_secret'] = opts.clientSecret;
    }

    const response = await this._postTokenRequest<{
      access_token: string;
      refresh_token: string;
      expires_in: number;
      id_token?: unknown;
    }>(opts.tokenUrl, params);

    const expiresInMs = response.expires_in * 1000;
    const idToken = readIdToken(response);
    return {
      accessToken: response.access_token,
      refreshToken: response.refresh_token,
      expiresAt: Date.now() + expiresInMs,
      ...(idToken ? { idToken } : {}),
    };
  }

  async refreshAccessToken(
    tokenUrl: string,
    clientId: string,
    refreshToken: string,
    clientSecret?: string,
  ): Promise<{ accessToken: string; expiresAt: number; idToken?: string }> {
    const params: Record<string, string> = {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: refreshToken,
    };
    if (clientSecret) {
      params['client_secret'] = clientSecret;
    }

    const response = await this._postTokenRequest<{
      access_token?: unknown;
      expires_in?: unknown;
      id_token?: unknown;
      error?: unknown;
    }>(tokenUrl, params);

    // A 200 is not proof of a usable token: `expires_in` is OPTIONAL (RFC 6749
    // 5.1) and some servers report failure in a 200 body (GitHub's
    // `{"error":"bad_refresh_token"}`). Persisting `undefined` / `NaN` here
    // makes `restoreTokens` reject the record on the next start and discard the
    // whole grant — the full re-consent loss of #9939, via the write path.
    if (typeof response?.access_token !== 'string' || !response.access_token) {
      throw new Error(
        `OAuth refresh response carried no access_token${
          readOAuthErrorCode(response) ? ` (error=${readOAuthErrorCode(response)})` : ''
        }`,
      );
    }
    // Absent or unusable `expires_in` falls back to a conservative lifetime
    // rather than NaN: the token still works, it is just refreshed sooner.
    const expiresInSec =
      typeof response.expires_in === 'number' && Number.isFinite(response.expires_in)
        ? response.expires_in
        : DEFAULT_TOKEN_LIFETIME_SEC;
    const expiresInMs = expiresInSec * 1000;
    const idToken = readIdToken(response);
    return {
      accessToken: response.access_token,
      expiresAt: Date.now() + expiresInMs,
      ...(idToken ? { idToken } : {}),
    };
  }

  private _postTokenRequest<T>(
    tokenUrl: string,
    params: Record<string, string>,
  ): Promise<T> {
    this._validateHttpsUrl(tokenUrl, 'tokenUrl');
    // On Android/iOS this goes out through native HTTP, because Capacitor patches XHR
    // (`CapacitorHttp.enabled`). Keep it that way: the WebView's own requests carry an
    // `Origin` header, which Microsoft rejects for native redirects (#9546).
    const body = new URLSearchParams(params);
    const headers = new HttpHeaders().set(
      'Content-Type',
      'application/x-www-form-urlencoded',
    );
    return firstValueFrom(this._http.post<T>(tokenUrl, body.toString(), { headers }));
  }

  storeTokens(pluginId: string, tokens: PluginOAuthTokens): void {
    this._tokenStore.set(pluginId, tokens);
    this._refreshPromises.delete(pluginId);
  }

  hasTokens(pluginId: string): boolean {
    return this._tokenStore.has(pluginId);
  }

  clearTokens(pluginId: string): void {
    this._tokenStore.delete(pluginId);
    this._refreshPromises.delete(pluginId);
  }

  clearTokensByPrefix(prefix: string): void {
    for (const key of this._tokenStore.keys()) {
      if (key.startsWith(prefix)) {
        this.clearTokens(key);
      }
    }
  }

  serializeTokens(pluginId: string): string | null {
    const tokens = this._tokenStore.get(pluginId);
    return tokens ? JSON.stringify(tokens) : null;
  }

  restoreTokens(pluginId: string, serialized: string): void {
    try {
      const tokens = JSON.parse(serialized) as PluginOAuthTokens;
      if (
        !tokens?.accessToken ||
        !tokens?.refreshToken ||
        !tokens?.tokenUrl ||
        !tokens?.clientId ||
        typeof tokens?.expiresAt !== 'number' ||
        isNaN(tokens.expiresAt)
      ) {
        PluginLog.warn(`Invalid stored OAuth tokens for plugin ${pluginId}, discarding`);
        return;
      }
      try {
        this._validateHttpsUrl(tokens.tokenUrl, 'stored tokenUrl');
      } catch {
        PluginLog.warn(`Stored tokenUrl for plugin ${pluginId} is not HTTPS, discarding`);
        return;
      }
      this.storeTokens(pluginId, tokens);
    } catch (e) {
      PluginLog.warn(`Failed to parse stored OAuth tokens for plugin ${pluginId}`, e);
    }
  }

  async getValidToken(pluginId: string): Promise<string | null> {
    return (await this._getValidTokens(pluginId))?.accessToken ?? null;
  }

  /** The OIDC ID token of the grant (null if the provider issued none), refreshed like the access token. */
  async getValidIdToken(pluginId: string): Promise<string | null> {
    return (await this._getValidTokens(pluginId))?.idToken ?? null;
  }

  private async _getValidTokens(pluginId: string): Promise<PluginOAuthTokens | null> {
    const tokens = this._tokenStore.get(pluginId);
    if (!tokens) {
      return null;
    }

    if (tokens.expiresAt - Date.now() > TOKEN_REFRESH_BUFFER_MS) {
      return tokens;
    }

    // Deduplicate concurrent refresh calls to avoid token rotation issues
    const existing = this._refreshPromises.get(pluginId);
    if (existing) {
      return existing;
    }

    const refreshPromise = this._doRefresh(pluginId, tokens).finally(() => {
      if (this._refreshPromises.get(pluginId) === refreshPromise) {
        this._refreshPromises.delete(pluginId);
      }
    });
    this._refreshPromises.set(pluginId, refreshPromise);
    return refreshPromise;
  }

  private async _doRefresh(
    pluginId: string,
    tokens: PluginOAuthTokens,
  ): Promise<PluginOAuthTokens | null> {
    try {
      PluginLog.log(`Refreshing token for plugin ${pluginId}`);
      const refreshed = await this.refreshAccessToken(
        tokens.tokenUrl,
        tokens.clientId,
        tokens.refreshToken,
        tokens.clientSecret,
      );
      // The store can have moved on during the network round trip: the user hit
      // Disconnect (`clearTokens`), or a re-auth stored a fresh grant. Writing
      // our now-stale record back would undo either — and `tokensRefreshed$`
      // makes the bridge persist it to IndexedDB, so the resurrection survives
      // a restart.
      if (this._tokenStore.get(pluginId) !== tokens) {
        PluginLog.log(`Discarding refreshed token for plugin ${pluginId}: store changed`);
        return null;
      }
      // The ID token shares the access token's lifetime: never keep an old one
      // past a refresh that did not issue a new one.
      const updated: PluginOAuthTokens = {
        ...tokens,
        accessToken: refreshed.accessToken,
        expiresAt: refreshed.expiresAt,
        idToken: refreshed.idToken,
      };
      this._tokenStore.set(pluginId, updated);
      this.tokensRefreshed$.next(pluginId);
      return updated;
    } catch (err) {
      if (this._tokenStore.get(pluginId) !== tokens) {
        return null;
      }
      PluginLog.err(`Failed to refresh token for plugin ${pluginId}`, err);
      // Only a real rejection by the authorization server means the refresh token is
      // dead. Dropping credentials on a transient failure (offline, 5xx, proxy error)
      // silently deletes them from disk and forces a full re-consent — see #9939.
      // Same store-identity guard as the success path: a slow refresh can land
      // after the user re-authenticated, and deleting then drops a brand-new
      // valid grant from memory and (via tokenInvalidated$) from IndexedDB.
      if (isTerminalOAuthRefreshError(err) && this._tokenStore.get(pluginId) === tokens) {
        this._tokenStore.delete(pluginId);
        this.tokenInvalidated$.next(pluginId);
      }
      return null;
    }
  }

  waitForRedirectCode(pluginId: string, expectedState: string): Promise<string> {
    // Reject any existing pending redirect as superseded
    if (this._pendingRedirect) {
      this._pendingRedirect.reject(new Error('OAuth flow superseded by a new request'));
      this._pendingRedirect = null;
    }

    return new Promise<string>((resolve, reject) => {
      PluginLog.log(`Waiting for OAuth redirect code for plugin ${pluginId}`);
      const timeoutId = setTimeout(() => {
        this._pendingRedirect = null;
        reject(
          new Error(
            `OAuth redirect timed out after ${OAUTH_REDIRECT_TIMEOUT_MS / 1000}s for plugin ${pluginId}`,
          ),
        );
      }, OAUTH_REDIRECT_TIMEOUT_MS);
      this._pendingRedirect = {
        resolve: (code: string) => {
          clearTimeout(timeoutId);
          resolve(code);
        },
        reject: (err: Error) => {
          clearTimeout(timeoutId);
          reject(err);
        },
        expectedState,
      };
    });
  }

  handleRedirectCode(code: string, state?: string): void {
    if (this._pendingRedirect) {
      if (state !== this._pendingRedirect.expectedState) {
        PluginLog.warn('OAuth state mismatch – ignoring callback');
        return;
      }
      this._pendingRedirect.resolve(code);
      this._pendingRedirect = null;
    } else {
      PluginLog.warn('Received OAuth code but no pending flow');
    }
  }

  handleRedirectError(error: string, state?: string): void {
    if (this._pendingRedirect) {
      // Allow errors without state — these originate locally (preload/main
      // process error before reaching the IdP, e.g. failed_to_open_browser)
      // and are not CSRF-relevant. State validation only matters when state
      // is provided (e.g., echoed back by the IdP on a real error redirect).
      if (state != null && state !== this._pendingRedirect.expectedState) {
        PluginLog.warn('OAuth error state mismatch – ignoring callback');
        return;
      }
      this._pendingRedirect.reject(new Error(error));
      this._pendingRedirect = null;
    }
  }
}

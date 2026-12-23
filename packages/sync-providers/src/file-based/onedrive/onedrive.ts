import type { SyncLogger } from '@sp/sync-core';
import type { ProviderPlatformInfo } from '../../platform/provider-platform-info';
import type { WebFetchFactory } from '../../platform/web-fetch-factory';
import {
  executeNativeRequestWithRetry,
  type NativeHttpExecutor,
} from '../../http/native-http-retry';
import type { SyncCredentialStorePort } from '../../credential-store-port';
import type { FileSyncProvider, SyncProviderAuthHelper } from '../../provider-types';
import {
  AuthFailSPError,
  HttpNotOkAPIError,
  MissingRefreshTokenAPIError,
  NoRevAPIError,
  RemoteFileNotFoundAPIError,
  TooManyRequestsAPIError,
  UploadRevToMatchMismatchAPIError,
} from '../../errors';
import { assertUploadedSizeMatches } from '../verify-upload-size';
import { generateCodeVerifier, generateCodeChallenge } from '../../pkce';
import type { OneDrivePrivateCfg, OneDriveTokenResponse } from './onedrive.model';

export const PROVIDER_ID_ONEDRIVE = 'OneDrive' as const;

export interface OneDriveDeps {
  logger: SyncLogger;
  platformInfo: ProviderPlatformInfo;
  webFetch: WebFetchFactory;
  credentialStore: SyncCredentialStorePort<
    typeof PROVIDER_ID_ONEDRIVE,
    OneDrivePrivateCfg
  >;
  officialClientId: string | null;
  hasOfficialClientId: boolean;
  addOAuthState: (provider: string, state: string) => void;
  isElectron: boolean;
  nativeHttpExecutor: NativeHttpExecutor;
}

const ONEDRIVE_PROTOCOL = {
  graphApiBaseUrl: 'https://graph.microsoft.com/v1.0',
  scope: 'offline_access Files.ReadWrite.AppFolder',
  redirectUri: 'https://login.microsoftonline.com/common/oauth2/nativeclient',
  electronRedirectUri: 'superproductivity://oauth-callback/onedrive',
  tokenRefreshSkewMs: 60_000,
} as const;

const ONEDRIVE_DEFAULTS = {
  tenantId: 'common',
  syncFolderPath: 'Super Productivity',
} as const;

// Allowlist of Microsoft Graph sovereign hosts. `_request` accepts absolute
// URLs (for @odata.nextLink pass-through; no caller passes one since listFiles
// was removed), but the request carries the user's Bearer token — sending it to
// an attacker-controlled host would leak the token. Any other host throws.
const ONEDRIVE_GRAPH_HOSTS: ReadonlySet<string> = new Set([
  'graph.microsoft.com',
  'graph.microsoft.us',
  'dod-graph.microsoft.us',
  'microsoftgraph.chinacloudapi.cn',
  'graph.microsoft.de',
]);

export class OneDrive implements FileSyncProvider<
  typeof PROVIDER_ID_ONEDRIVE,
  OneDrivePrivateCfg
> {
  readonly id = PROVIDER_ID_ONEDRIVE;
  readonly isUploadForcePossible = true;
  readonly maxConcurrentRequests = 4;

  readonly privateCfg: SyncCredentialStorePort<
    typeof PROVIDER_ID_ONEDRIVE,
    OneDrivePrivateCfg
  >;

  private _ensuredFolderPath: string | null = null;
  private _folderEnsureInFlightPath: string | null = null;
  private _folderEnsureInFlightPromise: Promise<void> | null = null;
  private _tokenRefreshInFlightPromise: Promise<string> | null = null;
  private readonly _devPath?: string;
  private readonly _deps: OneDriveDeps;

  constructor(cfg: { devPath?: string }, deps: OneDriveDeps) {
    this._devPath = cfg.devPath;
    this._deps = deps;
    this.privateCfg = deps.credentialStore;
  }

  async isReady(): Promise<boolean> {
    const cfg = await this.privateCfg.load();
    const resolvedClientId = this._resolveClientId(cfg || {});
    return !!(resolvedClientId && cfg?.accessToken && cfg?.refreshToken);
  }

  async setPrivateCfg(privateCfg: OneDrivePrivateCfg): Promise<void> {
    await this.privateCfg.setComplete(privateCfg);
  }

  async clearAuthCredentials(): Promise<void> {
    const cfg = await this.privateCfg.load();
    if (!cfg) {
      return;
    }
    // Null without awaiting: clearAuthCredentials can be called from inside
    // the refresh IIFE (invalid_grant path), so awaiting would deadlock.
    // NOTE: an external concurrent call (e.g. user disconnect) has a narrow
    // TOCTOU window — the in-flight IIFE may still overwrite cleared creds
    // if its refresh succeeds. Risk is low in practice and would self-correct
    // on the next sync cycle.
    this._tokenRefreshInFlightPromise = null;
    await this.privateCfg.setComplete({
      ...cfg,
      accessToken: '',
      refreshToken: '',
      tokenExpiresAt: 0,
    });
  }

  private async _clearIfConfigMatches(cfg: Partial<OneDrivePrivateCfg>): Promise<void> {
    const currentCfg = await this.privateCfg.load();
    if (
      currentCfg?.refreshToken === cfg.refreshToken &&
      currentCfg?.clientId === cfg.clientId &&
      currentCfg?.tenantId === cfg.tenantId
    ) {
      await this.clearAuthCredentials();
    }
  }

  async getAuthHelper(): Promise<SyncProviderAuthHelper> {
    const cfg = await this._cfgOrError();
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = await generateCodeChallenge(codeVerifier);
    const tenant = cfg.tenantId || ONEDRIVE_DEFAULTS.tenantId;
    const redirectUri = this._getRedirectUri();

    const state = Array.from(crypto.getRandomValues(new Uint8Array(32)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    this._deps.addOAuthState('onedrive', state);

    const authUrl =
      `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize` +
      `?client_id=${encodeURIComponent(cfg.clientId)}` +
      '&response_type=code' +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&scope=${encodeURIComponent(ONEDRIVE_PROTOCOL.scope)}` +
      `&code_challenge=${encodeURIComponent(codeChallenge)}` +
      '&code_challenge_method=S256' +
      `&state=${encodeURIComponent(state)}`;

    return {
      authUrl,
      codeVerifier,
      verifyCodeChallenge: async <T>(authCode: string) => {
        return (await this._exchangeAuthCode(authCode, codeVerifier, cfg)) as T;
      },
    };
  }

  async getFileRev(targetPath: string, _localRev: string): Promise<{ rev: string }> {
    const cfg = await this._cfgOrError();
    try {
      const item = await this._requestJson<{ eTag?: string }>(
        this._getDriveItemPath(targetPath, cfg),
      );
      return { rev: item.eTag || '' };
    } catch (e) {
      this._mapAndThrow(e);
    }
    throw new RemoteFileNotFoundAPIError();
  }

  async downloadFile(targetPath: string): Promise<{ rev: string; dataStr: string }> {
    const cfg = await this._cfgOrError();
    try {
      const driveItemPath = this._getDriveItemPath(targetPath, cfg);
      const metadataBefore = await this._requestJson<{ eTag?: string }>(driveItemPath);
      const response = await this._request({
        method: 'GET',
        path: `${driveItemPath}/content`,
      });
      const dataStr = await response.text();
      const revFromContentHeaders = this._getResponseETag(response);
      if (revFromContentHeaders) {
        return {
          rev: revFromContentHeaders,
          dataStr,
        };
      }

      // Without a content ETag, only use metadata that stayed unchanged across
      // the read. A newer revision could otherwise authorize uploading stale data.
      if (!metadataBefore.eTag) {
        throw new NoRevAPIError('OneDrive download missing eTag');
      }
      const metadataAfter = await this._requestJson<{ eTag?: string }>(driveItemPath);
      if (metadataBefore.eTag !== metadataAfter.eTag) {
        throw new UploadRevToMatchMismatchAPIError('OneDrive changed during download');
      }
      return {
        rev: metadataBefore.eTag,
        dataStr,
      };
    } catch (e) {
      this._mapAndThrow(e);
    }
    throw new RemoteFileNotFoundAPIError();
  }

  async uploadFile(
    targetPath: string,
    dataStr: string,
    revToMatch: string | null,
    isForceOverwrite = false,
  ): Promise<{ rev: string }> {
    const cfg = await this._cfgOrError();
    try {
      await this._ensureSyncFolderExistsCached(cfg);
      const headers = new Headers();
      headers.set('Content-Type', 'text/plain');
      let uploadPath = `${this._getDriveItemPath(targetPath, cfg)}/content`;
      if (!isForceOverwrite && revToMatch) {
        headers.set('If-Match', revToMatch);
      } else if (!isForceOverwrite && !revToMatch) {
        // Microsoft documents conflictBehavior=fail as the way to prevent
        // overwriting existing items on the small-upload endpoint.
        // https://learn.microsoft.com/en-gb/onedrive/developer/rest-api/api/driveitem_put_content
        uploadPath += '?@microsoft.graph.conflictBehavior=fail';
      }

      const response = await this._request({
        method: 'PUT',
        path: uploadPath,
        headers,
        body: dataStr,
      });
      const result = (await response.json()) as { eTag?: string; size?: number };
      if (!result.eTag) {
        throw new NoRevAPIError('OneDrive upload missing eTag');
      }
      // Fail loudly on a truncated/partial write instead of silently storing a
      // corrupt sync file (#8604). The Graph driveItem PUT response carries the
      // stored byte size. See assertUploadedSizeMatches.
      assertUploadedSizeMatches(dataStr, result.size, targetPath);
      return { rev: result.eTag };
    } catch (e) {
      this._mapAndThrow(e);
    }
    throw new UploadRevToMatchMismatchAPIError();
  }

  async removeFile(targetPath: string): Promise<void> {
    const cfg = await this._cfgOrError();
    try {
      await this._request({
        method: 'DELETE',
        path: this._getDriveItemPath(targetPath, cfg),
      });
    } catch (e) {
      this._mapAndThrow(e);
    }
  }

  // ---- private helpers ----

  private _getDriveItemPath(targetPath: string, cfg: OneDrivePrivateCfg): string {
    const relativeTargetPath = this._normalizeRelativePath(targetPath);
    const cfgPath = this._getSyncFolderPath(cfg);
    const fullPath = this._joinPathSegments(cfgPath, relativeTargetPath);
    const encodedPath = this._encodePath(fullPath);
    return `/me/drive/special/approot:/${encodedPath}:`;
  }

  private _getSyncFolderPath(cfg: OneDrivePrivateCfg): string {
    return this._joinPathSegments(this._devPath || '', cfg?.syncFolderPath || '');
  }

  private _normalizeRelativePath(path: string): string {
    return path
      .split('/')
      .map((segment) => segment.trim())
      .filter(Boolean)
      .join('/');
  }

  private _joinPathSegments(...parts: string[]): string {
    return parts
      .map((part) => this._normalizeRelativePath(part))
      .filter(Boolean)
      .join('/');
  }

  private _encodePath(path: string): string {
    return this._normalizeRelativePath(path)
      .split('/')
      .filter(Boolean)
      .map((segment) => encodeURIComponent(segment))
      .join('/');
  }

  private _getResponseETag(response: Response): string {
    return response.headers.get('etag') || response.headers.get('ETag') || '';
  }

  private async _ensureSyncFolderExistsCached(cfg: OneDrivePrivateCfg): Promise<void> {
    const folderPath = this._getSyncFolderPath(cfg);
    if (!folderPath) {
      return;
    }

    if (this._ensuredFolderPath === folderPath) {
      return;
    }

    if (
      this._folderEnsureInFlightPromise &&
      this._folderEnsureInFlightPath === folderPath
    ) {
      await this._folderEnsureInFlightPromise;
      return;
    }

    this._folderEnsureInFlightPath = folderPath;
    this._folderEnsureInFlightPromise = this._ensureSyncFolderExists(cfg)
      .then(() => {
        this._ensuredFolderPath = folderPath;
      })
      .finally(() => {
        this._folderEnsureInFlightPath = null;
        this._folderEnsureInFlightPromise = null;
      });

    await this._folderEnsureInFlightPromise;
  }

  private async _ensureSyncFolderExists(cfg: OneDrivePrivateCfg): Promise<void> {
    const folderPath = this._getSyncFolderPath(cfg);
    if (!folderPath) {
      return;
    }

    // Probe the full path first — if it exists, skip per-segment creation entirely.
    const fullPath = `/me/drive/special/approot:/${this._encodePath(folderPath)}`;
    try {
      await this._request({ method: 'GET', path: fullPath });
      return;
    } catch (e) {
      if (e instanceof HttpNotOkAPIError && e.response.status === 404) {
        // Folder not found — fall through to create the folder chain.
      } else {
        throw e;
      }
    }

    const segments = folderPath.split('/').filter(Boolean);
    let currentPath = '';

    for (const segment of segments) {
      const parentPath = currentPath;
      currentPath = parentPath ? `${parentPath}/${segment}` : segment;

      const createPath = parentPath
        ? `/me/drive/special/approot:/${this._encodePath(parentPath)}:/children`
        : '/me/drive/special/approot/children';

      try {
        await this._request({
          method: 'POST',
          path: createPath,
          headers: new Headers({ 'Content-Type': 'application/json' }), // eslint-disable-line @typescript-eslint/naming-convention
          body: JSON.stringify({
            name: segment,
            folder: {},
            // eslint-disable-next-line @typescript-eslint/naming-convention
            '@microsoft.graph.conflictBehavior': 'fail',
          }),
        });
      } catch (e) {
        const err = e as HttpNotOkAPIError;
        if (err?.response?.status === 409) {
          const parsed = this._parseGraphError(err.body);
          if (parsed.code === 'nameAlreadyExists') {
            continue;
          }
        }
        throw e;
      }
    }
  }

  private async _cfgOrError(): Promise<OneDrivePrivateCfg> {
    const cfg = (await this.privateCfg.load()) || ({} as Partial<OneDrivePrivateCfg>);
    const resolvedClientId = this._resolveClientId(cfg);
    if (!resolvedClientId) {
      throw new Error('OneDrive clientId is required');
    }
    return {
      ...cfg,
      useCustomApp:
        cfg.useCustomApp !== undefined
          ? cfg.useCustomApp
          : !this._deps.hasOfficialClientId,
      clientId: resolvedClientId,
      tenantId: cfg.tenantId || ONEDRIVE_DEFAULTS.tenantId,
      syncFolderPath: cfg.syncFolderPath || ONEDRIVE_DEFAULTS.syncFolderPath,
    };
  }

  private _resolveClientId(cfg: Partial<OneDrivePrivateCfg>): string | null {
    if (cfg.useCustomApp === true) {
      return cfg.clientId || null;
    }

    if (cfg.useCustomApp === false) {
      return this._deps.officialClientId || cfg.clientId || null;
    }

    return cfg.clientId || this._deps.officialClientId || null;
  }

  private async _exchangeAuthCode(
    authCode: string,
    codeVerifier: string,
    cfg: OneDrivePrivateCfg,
  ): Promise<OneDrivePrivateCfg> {
    const tokenData = await this._requestOAuthToken(cfg, {
      grantType: 'authorization_code',
      authCode,
      codeVerifier,
      redirectUri: this._getRedirectUri(),
    });
    const expiresInMs = tokenData.expires_in * 1000;

    return {
      ...cfg,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || cfg.refreshToken,
      tokenExpiresAt: Date.now() + expiresInMs,
      // Set even if unknown, so it can't stay behind from the previous sign-in.
      accountId: await this._getAppFolderId(tokenData.access_token),
    };
  }

  /**
   * The app folder's ID tells accounts apart (#12731): the scope covers neither
   * the profile nor the drive. Best effort: `undefined` makes the next sign-in
   * count as another account.
   */
  private async _getAppFolderId(accessToken: string): Promise<string | undefined> {
    try {
      const response = await this._deps.webFetch()(
        `${ONEDRIVE_PROTOCOL.graphApiBaseUrl}/me/drive/special/approot`,
        { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (response.ok) {
        const item = (await response.json()) as {
          id?: string;
          parentReference?: { driveId?: string };
        };
        // An item ID is only documented as unique within its drive, but the
        // documented answer has no drive ID, so don't depend on it.
        return item.id && `${item.parentReference?.driveId ?? ''}/${item.id}`;
      }
      this._deps.logger.warn('[OneDrive] Could not get the app folder ID', {
        status: response.status,
      });
    } catch (e) {
      this._deps.logger.warn('[OneDrive] Could not get the app folder ID', {
        name: e instanceof Error ? e.name : typeof e,
      });
    }
    return undefined;
  }

  /** Adds the account to a sign-in that has none stored yet (#12731). */
  private async _storeAccountId(accessToken: string): Promise<void> {
    const accountId = await this._getAppFolderId(accessToken);
    const currentCfg = await this.privateCfg.load();
    if (accountId && currentCfg?.accessToken === accessToken) {
      await this.privateCfg.setComplete({ ...currentCfg, accountId });
    }
  }

  private async _refreshAccessTokenIfNeeded(cfg: OneDrivePrivateCfg): Promise<string> {
    const expiresAt = cfg.tokenExpiresAt || 0;
    if (
      cfg.accessToken &&
      Date.now() < expiresAt - ONEDRIVE_PROTOCOL.tokenRefreshSkewMs
    ) {
      return cfg.accessToken;
    }
    if (!cfg.refreshToken) {
      throw new MissingRefreshTokenAPIError();
    }

    if (this._tokenRefreshInFlightPromise) {
      return this._tokenRefreshInFlightPromise;
    }

    this._tokenRefreshInFlightPromise = (async () => {
      try {
        const tokenData = await this._requestOAuthToken(cfg, {
          grantType: 'refresh_token',
          refreshToken: cfg.refreshToken,
        });
        const expiresInMs = tokenData.expires_in * 1000;

        const currentCfg = await this.privateCfg.load();
        if (
          !currentCfg?.refreshToken ||
          currentCfg.refreshToken !== cfg.refreshToken ||
          currentCfg.clientId !== cfg.clientId ||
          currentCfg.tenantId !== cfg.tenantId
        ) {
          this._deps.logger.warn(
            '[OneDrive] Credentials changed during token refresh, discarding refresh result',
          );
          // Throw a plain Error — MissingRefreshTokenAPIError would trigger
          // clearAuthCredentials() in the 401-retry path, wiping the *newer* creds.
          throw new Error('OneDrive: stale refresh discarded');
        }

        const updatedCfg: OneDrivePrivateCfg = {
          ...currentCfg,
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token || currentCfg.refreshToken,
          tokenExpiresAt: Date.now() + expiresInMs,
        };

        await this.privateCfg.setComplete(updatedCfg);
        if (updatedCfg.accessToken && !updatedCfg.accountId) {
          await this._storeAccountId(updatedCfg.accessToken);
        }
        return updatedCfg.accessToken || '';
      } finally {
        this._tokenRefreshInFlightPromise = null;
      }
    })();

    return this._tokenRefreshInFlightPromise;
  }

  private _buildOAuthTokenUrl(tenantId: string): string {
    return `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;
  }

  private _buildOAuthTokenRequestBody(
    cfg: OneDrivePrivateCfg,
    req: OAuthTokenRequest,
  ): URLSearchParams {
    const bodyBase = {
      client_id: cfg.clientId,
      scope: ONEDRIVE_PROTOCOL.scope,
    };

    if (req.grantType === 'authorization_code') {
      return new URLSearchParams({
        ...bodyBase,
        grant_type: 'authorization_code',
        code: req.authCode || '',
        redirect_uri: req.redirectUri || ONEDRIVE_PROTOCOL.redirectUri,
        code_verifier: req.codeVerifier || '',
      });
    }

    return new URLSearchParams({
      ...bodyBase,
      grant_type: 'refresh_token',
      refresh_token: req.refreshToken || '',
    });
  }

  private async _requestOAuthToken(
    cfg: OneDrivePrivateCfg,
    req: OAuthTokenRequest,
  ): Promise<OneDriveTokenResponse> {
    const tenant = cfg.tenantId || ONEDRIVE_DEFAULTS.tenantId;
    const response = await this._postOAuthToken(
      this._buildOAuthTokenUrl(tenant),
      this._buildOAuthTokenRequestBody(cfg, req),
      req.grantType,
    );

    if (!response.ok) {
      const body = await response.text();
      const { error, errorDescription } = this._parseOAuthTokenError(body);

      // The OAuth token endpoint's error body carries only protocol/config
      // diagnostics (the standard `error` code plus an AADSTS message), never
      // user content — so the short `error` identity is safe to log. The
      // longer human-readable `errorDescription` is routed to the UI via
      // HttpNotOkAPIError.detail, not the structured log.
      this._deps.logger.warn('[OneDrive] OAuth token request failed', {
        status: response.status,
        grantType: req.grantType,
        error,
      });

      if (response.status === 400 && error === 'invalid_grant') {
        if (req.grantType === 'refresh_token') {
          this._deps.logger.warn(
            '[OneDrive] Refresh token revoked (invalid_grant), clearing credentials',
          );
          await this._clearIfConfigMatches({
            refreshToken: req.refreshToken,
            clientId: cfg.clientId,
            tenantId: cfg.tenantId,
          });
          throw new MissingRefreshTokenAPIError();
        }
      }
      if (response.status === 401 && req.grantType === 'refresh_token') {
        this._deps.logger.warn(
          '[OneDrive] Token endpoint returned 401, clearing credentials',
        );
        await this._clearIfConfigMatches({
          refreshToken: req.refreshToken,
          clientId: cfg.clientId,
          tenantId: cfg.tenantId,
        });
        throw new MissingRefreshTokenAPIError();
      }
      const redactedBody = this._redactTokenBody(body);
      const tokenError = new HttpNotOkAPIError(response, redactedBody);
      // Surface the Azure error_description (e.g. "AADSTS7000218: ...") to the
      // UI so a misconfigured Entra app registration is self-diagnosable. This
      // is the common authorization_code failure mode: the authorize step
      // succeeds, then token redemption 400s because the app isn't a public
      // client.
      if (errorDescription) {
        tokenError.detail = errorDescription.slice(0, 300);
      }
      throw tokenError;
    }

    return (await response.json()) as OneDriveTokenResponse;
  }

  /**
   * POST to the token endpoint. On native platforms this must go through
   * native HTTP: the WebView fetch adds an `Origin` header, and Entra only
   * accepts cross-origin token redemption for SPA registrations — native
   * ("Mobile and desktop") ones fail with AADSTS90023 (#9546). Electron
   * strips `Origin`, so web/Electron keep using fetch.
   *
   * shortcut: iOS included, although CapacitorHttp there uses
   * URLSession.shared, whose stale connections caused persistent -1005 errors
   * for Dropbox that retries did not fix (#6333). WKWebView cannot drop
   * `Origin`, so there is no working alternative. Upgrade path if -1005 shows
   * up: add a `disableRedirects` field to `NativeHttpRequestConfig`, pass it
   * through in `executeNativeRequestWithRetry` and set it here on iOS —
   * Capacitor then uses a fresh URLSession per request.
   */
  private async _postOAuthToken(
    url: string,
    body: URLSearchParams,
    grantType: OAuthTokenRequest['grantType'],
  ): Promise<Response> {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' }; // eslint-disable-line @typescript-eslint/naming-convention
    if (!this._deps.platformInfo.isNativePlatform) {
      return this._deps.webFetch()(url, { method: 'POST', headers, body });
    }

    const nativeResponse = await executeNativeRequestWithRetry(
      { url, method: 'POST', headers, data: body.toString() },
      {
        executor: this._deps.nativeHttpExecutor,
        logger: this._deps.logger,
        label: '[OneDrive]',
        // An auth code is single-use and the exchange is user-initiated; the
        // user can simply retry. Refresh keeps the default transient retries.
        maxRetries: grantType === 'authorization_code' ? 0 : undefined,
      },
    );
    // CapacitorHttp auto-parses JSON responses, so data may be an object.
    const data = nativeResponse.data;
    const text = typeof data === 'string' ? data : JSON.stringify(data ?? '');
    return new Response(text, { status: nativeResponse.status });
  }

  private _getRedirectUri(): string {
    if (!this._deps.isElectron) {
      return ONEDRIVE_PROTOCOL.redirectUri;
    }
    return ONEDRIVE_PROTOCOL.electronRedirectUri;
  }

  private async _request(options: ApiRequestOptions, isRetry = false): Promise<Response> {
    const cfg = await this._cfgOrError();
    const accessToken = await this._refreshAccessTokenIfNeeded(cfg);
    const isUploadRequest = options.method === 'PUT' && options.path.endsWith('/content');

    this._deps.logger.normal('OneDrive.request', {
      method: options.method,
      isUpload: isUploadRequest,
    });

    const requestHeaders = new Headers(options.headers);
    requestHeaders.set('Authorization', `Bearer ${accessToken}`);

    // Accept absolute URLs verbatim (e.g. @odata.nextLink, sovereign clouds).
    // Microsoft documents nextLink as opaque, so stripping/re-adding a base
    // would silently 404 if the prefix ever drifts (graph.microsoft.us,
    // /beta rewrites). Relative paths still get the standard base prepended.
    // Absolute URLs are gated by an HTTPS + Graph-host allowlist so a
    // tampered nextLink can't redirect this request's Bearer token to a
    // hostile origin.
    let fullUrl: string;
    if (/^https?:\/\//i.test(options.path)) {
      const parsed = new URL(options.path);
      if (parsed.protocol !== 'https:' || !ONEDRIVE_GRAPH_HOSTS.has(parsed.hostname)) {
        throw new Error(
          `OneDrive refused to send bearer token to non-Graph host: ${parsed.host}`,
        );
      }
      fullUrl = parsed.toString();
    } else {
      fullUrl = `${ONEDRIVE_PROTOCOL.graphApiBaseUrl}${options.path}`;
    }

    const response = await this._deps.webFetch()(fullUrl, {
      method: options.method,
      headers: requestHeaders,
      body: options.body,
    });

    const responseBody = response.ok ? '' : await response.text();

    if (!response.ok) {
      const parsed = this._parseGraphError(responseBody);
      this._deps.logger.normal('OneDrive request error', {
        status: response.status,
        code: parsed.code || undefined,
      });
    }

    if (response.status === 401) {
      if (!isRetry) {
        try {
          await this._refreshAccessTokenIfNeeded({
            ...cfg,
            tokenExpiresAt: 0,
          });
          return this._request(options, true);
        } catch (refreshErr) {
          // Only clear credentials for permanent auth failures, not transient ones.
          // Stale-refresh (plain Error) is ignored — newer creds may exist.
          if (
            refreshErr instanceof MissingRefreshTokenAPIError ||
            refreshErr instanceof AuthFailSPError
          ) {
            await this._clearIfConfigMatches(cfg);
          }
          throw refreshErr;
        }
      }
      await this._clearIfConfigMatches(cfg);
      throw new AuthFailSPError('OneDrive 401');
    }

    if (response.status === 403) {
      const parsed = this._parseGraphError(responseBody);
      if (parsed.code === 'InvalidAuthenticationToken') {
        await this._clearIfConfigMatches(cfg);
      }
    }

    if (!response.ok) {
      throw new HttpNotOkAPIError(response, this._redactResponseBody(responseBody));
    }

    return response;
  }

  private async _requestJson<T>(path: string): Promise<T> {
    const response = await this._request({ method: 'GET', path });
    return (await response.json()) as T;
  }

  private _parseGraphError(body?: string): ParsedGraphError {
    if (!body) {
      return {};
    }

    try {
      const parsed = JSON.parse(body) as {
        error?: { code?: string; message?: string };
      };
      return {
        code: parsed.error?.code,
        message: parsed.error?.message,
      };
    } catch {
      return {};
    }
  }

  /**
   * Parse the standard OAuth 2.0 error fields from a token-endpoint failure
   * body. Azure returns `{ error, error_description, error_codes, ... }`; we
   * keep only the two safe diagnostic fields. `error` is a short standard
   * code (e.g. `invalid_grant`, `unauthorized_client`); `error_description`
   * holds the human-readable `AADSTSxxxxx` message.
   *
   * Not redundant with `HttpNotOkAPIError._extractErrorFromBody`: that returns
   * `error` (the short code), whereas we need `error_description` for the UI,
   * and we also need `error` before any error is constructed — to drive the
   * structured log and the `invalid_grant` credential-clearing branch.
   */
  private _parseOAuthTokenError(body: string): {
    error?: string;
    errorDescription?: string;
  } {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      const error = typeof parsed.error === 'string' ? parsed.error : undefined;
      const desc = parsed['error_description'];
      return {
        error,
        errorDescription: typeof desc === 'string' ? desc : undefined,
      };
    } catch {
      return {};
    }
  }

  private _mapAndThrow(error: unknown): never {
    if (error instanceof RemoteFileNotFoundAPIError) {
      throw error;
    }
    if (error instanceof AuthFailSPError) {
      throw error;
    }
    if (error instanceof HttpNotOkAPIError) {
      const status = error.response.status;
      if (status === 404) {
        this._ensuredFolderPath = null;
        throw new RemoteFileNotFoundAPIError();
      }
      if (status === 429) {
        throw new TooManyRequestsAPIError({
          status,
        });
      }
      if (status === 409 || status === 412) {
        throw new UploadRevToMatchMismatchAPIError();
      }
      if (status === 401 || status === 403) {
        throw new AuthFailSPError(`OneDrive auth failed (status=${status})`);
      }
    }

    throw error;
  }

  private _redactTokenBody(body: string): string {
    return this._redactSensitiveFields(body);
  }

  private _redactResponseBody(body: string): string {
    return this._redactSensitiveFields(body);
  }

  private _redactSensitiveFields(body: string): string {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      const sensitiveKeys = [
        'code',
        'code_verifier',
        'refresh_token',
        'access_token',
        'id_token',
      ];
      let changed = false;
      for (const key of sensitiveKeys) {
        if (key in parsed) {
          parsed[key] = '[REDACTED]';
          changed = true;
        }
      }
      return changed ? JSON.stringify(parsed) : body;
    } catch {
      return body;
    }
  }
}

interface ApiRequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  headers?: HeadersInit;
  body?: string;
}

interface ParsedGraphError {
  code?: string;
  message?: string;
}

interface OAuthTokenRequest {
  grantType: 'authorization_code' | 'refresh_token';
  authCode?: string;
  codeVerifier?: string;
  refreshToken?: string;
  redirectUri?: string;
}

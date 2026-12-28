import { extractErrorMessage as extractGenericErrorMessage } from '@sp/sync-core';

/**
 * Best-effort extraction of a meaningful message string from an unknown
 * thrown value, with one Super-Productivity-specific rewrite: zlib `Z_*`
 * error codes get translated into a human-readable "compression error: …"
 * form. Used as the message-derivation entry point for the privacy-safe
 * error classes below.
 */
export const extractErrorMessage = (err: unknown): string | null => {
  const message = extractGenericErrorMessage(err);
  if (typeof message === 'string' && message.startsWith('Z_')) {
    return `Compression error: ${message.replace('Z_', '').replace(/_/g, ' ').toLowerCase()}`;
  }
  return message;
};

/**
 * Base class for provider error types that need to retain a raw payload
 * for catch-site diagnostics (`.additionalLog`). Unlike the previous
 * app-side base class, this one does NOT log on construction — privacy
 * audits depend on every log path going through an injected
 * `SyncLogger`, never through error-constructor side effects.
 *
 * Callers must NEVER pass `additionalLog` directly into a logger; it
 * may contain raw user data. Use `toSyncLogError(err)` plus a
 * hand-curated meta object instead.
 */
export class AdditionalLogErrorBase<T = unknown[]> extends Error {
  additionalLog: T;

  constructor(...additional: unknown[]) {
    const extractedMessage = extractErrorMessage(additional[0]);
    super(extractedMessage ?? 'Unknown error');
    this.additionalLog = additional as T;
  }
}

// --------------API ERRORS--------------

export class NoRevAPIError extends AdditionalLogErrorBase {
  override name = 'NoRevAPIError';
}

export class FileHashCreationAPIError extends AdditionalLogErrorBase {
  override name = 'FileHashCreationAPIError';
}

export class TooManyRequestsAPIError extends AdditionalLogErrorBase<{
  status: number;
  retryAfter?: number;
  path?: string;
}> {
  override name = 'TooManyRequestsAPIError';
  readonly status: number;
  readonly retryAfter?: number;
  readonly path?: string;

  constructor(info: { status: number; retryAfter?: number; path?: string }) {
    super(`HTTP ${info.status} too many requests`);
    this.status = info.status;
    this.retryAfter = info.retryAfter;
    this.path = info.path;
    this.additionalLog = info;
  }
}

export class RemoteFileNotFoundAPIError extends AdditionalLogErrorBase {
  override name = 'RemoteFileNotFoundAPIError';
}

export class MissingRefreshTokenAPIError extends Error {
  override name = 'MissingRefreshTokenAPIError';
}

export class UploadRevToMatchMismatchAPIError extends AdditionalLogErrorBase {
  override name = 'UploadRevToMatchMismatchAPIError';
}

export class HttpNotOkAPIError extends AdditionalLogErrorBase {
  override name = 'HttpNotOkAPIError';
  /**
   * Raw `Response` object retained so callers can read `.status` /
   * `.statusText`.
   *
   * **Privacy invariant: never log `response.body` (the body stream) or
   * stream it into a structured logger.** It can contain user filenames
   * (PROPFIND multistatus) and other content. The `detail` field below is
   * the only sanctioned surface for body content, and that one is
   * UI-only — see its JSDoc.
   */
  response: Response;
  body?: string;
  /**
   * Parsed error excerpt from the body (max 300 chars). Kept separate
   * from `.message` so privacy-aware log paths default to logging only
   * `HTTP <status> <statusText>`; UI surfaces opt in to the longer
   * detail via `getErrorTxt`.
   *
   * **Privacy invariant: route `detail` to user-facing UI only. Never
   * pass it to `SyncLog` / structured logger meta** — Nextcloud's
   * `<s:message>` content (the typical source) often includes the
   * requested resource filename.
   */
  detail?: string;

  constructor(response: Response, body?: string) {
    super(response, body);
    this.response = response;
    this.body = body;
    const statusText = response.statusText || 'Unknown Status';

    if (body) {
      const safeBody =
        typeof body === 'string'
          ? body
          : (() => {
              try {
                return JSON.stringify(body);
              } catch {
                return String(body);
              }
            })();
      const parsed = HttpNotOkAPIError._extractErrorFromBody(safeBody);
      if (parsed) {
        this.detail = parsed;
      }
    }

    this.message = `HTTP ${response.status} ${statusText}`;
  }

  private static _extractErrorFromBody(rawBody: string): string {
    if (!rawBody) return '';
    const maxBodyLength = 300;
    // The matches and tag-stripping replaces below are quadratic on crafted input
    // (CodeQL js/polynomial-redos). Real error messages sit near the start of the
    // body, so scanning a prefix keeps them while bounding the cost.
    const maxScanLength = 20_000;
    const body = rawBody.slice(0, maxScanLength);

    const nextcloudMessageMatch = body.match(/<s:message[^>]*>(.*?)<\/s:message>/i);
    if (nextcloudMessageMatch && nextcloudMessageMatch[1]) {
      return nextcloudMessageMatch[1].trim().substring(0, maxBodyLength);
    }

    const webdavErrorMatch = body.match(/<d:error[^>]*>(.*?)<\/d:error>/i);
    if (webdavErrorMatch && webdavErrorMatch[1]) {
      return webdavErrorMatch[1].trim().substring(0, maxBodyLength);
    }

    const titleMatch = body.match(/<title[^>]*>(.*?)<\/title>/i);
    if (titleMatch && titleMatch[1]) {
      const title = titleMatch[1].trim();
      if (title && !title.match(/^(error|404|403|500)$/i)) {
        return title.substring(0, maxBodyLength);
      }
    }

    try {
      const jsonMatch = body.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (parsed.error) {
          return String(parsed.error).substring(0, maxBodyLength);
        }
        if (parsed.message) {
          return String(parsed.message).substring(0, maxBodyLength);
        }
      }
    } catch {
      // Not JSON, continue
    }

    let cleanBody = body;
    let previousBody: string;
    do {
      previousBody = cleanBody;
      cleanBody = cleanBody
        .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gim, '')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gim, '')
        .replace(/<script\b/gim, '')
        .replace(/<style\b/gim, '');
    } while (cleanBody !== previousBody);

    const withoutTags = cleanBody
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return withoutTags.substring(0, maxBodyLength);
  }
}

export class PotentialCorsError extends AdditionalLogErrorBase {
  override name = 'PotentialCorsError';
  url: string;

  constructor(url: string, ...args: unknown[]) {
    super(
      `Cross-Origin Request Blocked: The request to ${url} was blocked by CORS policy`,
      ...args,
    );
    this.url = url;
  }
}

// --------------SYNC PROVIDER ERRORS--------------

export class MissingCredentialsSPError extends Error {
  override name = 'MissingCredentialsSPError';
}

/**
 * Provider-level signal that a transient network failure has exhausted
 * the retry budget. Carries a user-facing message that is safe to display
 * directly (no hostnames, paths, tokens, or body content). The wrapper
 * layer matches this via `instanceof` so the contract is type-based, not
 * a string round-trip through regex classifiers.
 */
export class NetworkUnavailableSPError extends Error {
  override name = 'NetworkUnavailableSPError';
  constructor(
    message = 'Unable to connect to SuperSync server. Check your internet connection.',
  ) {
    super(message);
  }
}

/**
 * The SuperSync server refused this app version (`CLIENT_UPDATE_REQUIRED`).
 * The whole request was refused, so nothing was accepted or rejected: pending
 * ops must stay pending until the app is updated. Never an auth failure.
 * The message is fixed on purpose — no status, host or server text — so no
 * string classifier (retryable, network, quota) can misread it.
 */
export class ClientUpdateRequiredSPError extends Error {
  override name = 'ClientUpdateRequiredSPError';
  constructor() {
    super('SuperSync server requires a newer app version');
  }
}

export class WebDavNativeRequestError extends Error {
  override name = 'WebDavNativeRequestError';
  readonly code?: string | number;

  constructor(message: string, code?: string | number) {
    super(message);
    this.code = code;
  }
}

export class AuthFailSPError extends AdditionalLogErrorBase {
  override name = 'AuthFailSPError';
}

export class InvalidDataSPError extends AdditionalLogErrorBase {
  override name = 'InvalidDataSPError';
}

export class EmptyRemoteBodySPError extends InvalidDataSPError {
  override name = 'EmptyRemoteBodySPError';
}

/**
 * A web page came instead of the sync server's answer, e.g. a login, proxy or
 * maintenance page. Nothing is known about the sign-in (`AuthFailSPError`) or
 * the remote data: it is neither missing (`RemoteFileNotFoundAPIError`) nor
 * corrupt (`InvalidDataSPError`, which this must not extend: that allows
 * recovery from the backup and an overwrite). The sync fails and the next one
 * retries.
 */
export class WebPageResponseSPError extends Error {
  override name = 'WebPageResponseSPError';
  constructor() {
    super('The server answered with a web page instead of the sync data.');
  }
}

export class RemoteFileChangedUnexpectedly extends AdditionalLogErrorBase {
  override name = 'RemoteFileChangedUnexpectedly';
}

/**
 * Raised when a WebDAV PUT keeps returning 409 Conflict even after we
 * created the parent collection — i.e. the configured sync folder cannot
 * be resolved/written relative to the server root (a misconfigured Base
 * URL or Sync Folder Path, the classic Synology/raw-WebDAV setup mistake).
 *
 * Without this, the raw `HTTP 409 Conflict` (or a bare "Unknown error")
 * reaches the user, which gives no hint at the actual cause. The message
 * here is privacy-safe (no path, no response body) and actionable, so UI
 * surfaces can show it verbatim. Mirrors `NetworkUnavailableSPError`: a
 * fixed user-facing message matched by `instanceof`, not a string round-trip.
 */
export class WebDavSyncFolderUnusableSPError extends Error {
  override name = 'WebDavSyncFolderUnusableSPError';
  constructor() {
    super(
      'WebDAV server returned 409 (Conflict) and the sync folder could not be created. ' +
        'Check that the Base URL points to your WebDAV root and that the Sync Folder Path is correct and writable.',
    );
  }
}

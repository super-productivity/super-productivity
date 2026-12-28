import {
  HttpClient,
  HttpErrorResponse,
  HttpHeaders,
  HttpParams,
} from '@angular/common/http';
import { inject, Injectable, InjectionToken } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';
import type { NativeHttpExecutor } from '@sp/sync-providers/http';
import { PluginHttp, PluginHttpOptions } from './plugin-issue-provider.model';
import { IS_NATIVE_PLATFORM } from '../../util/is-native-platform';
// Reuses the app's OkHttp/URLSession-backed native HTTP executor. It lives under
// the WebDAV sync feature today, but is protocol-agnostic (a thin {url, method,
// headers, data} → response pipe). A future refactor could lift it to a neutral
// `NativeHttp` home shared by sync and plugins. See issue #8558.
import { APP_WEBDAV_NATIVE_HTTP } from '../../op-log/sync-providers/file-based/webdav/capacitor-webdav-http/app-webdav-native-http';

const DEFAULT_TIMEOUT = 30000;
const MIN_TIMEOUT = 1000;
const MAX_TIMEOUT = 120000;

/**
 * WebDAV/CalDAV verbs that Android's `HttpURLConnection` (the engine behind
 * Capacitor's native `CapacitorHttp`, which intercepts every non-GET/HEAD/
 * OPTIONS/TRACE XHR on-device) refuses with `ProtocolException`. Its allow-list
 * (AOSP's OkHttp-based impl) is OPTIONS/GET/HEAD/POST/PUT/DELETE/TRACE/PATCH. On
 * native platforms these are issued through the OkHttp/URLSession-backed
 * `WebDavHttp` executor instead, which supports the WebDAV verbs. Standard verbs,
 * including `PATCH`, keep using the normal `HttpClient` path (it handles JSON +
 * works on every platform).
 *
 * Scoped to the verbs the CalDAV plugins (events and todos) actually use
 * (discovery + query). Entries MUST stay within the set the native `WebDavHttp` plugin
 * implements (e.g. it rejects `MKCALENDAR`). See issues #8558 and #8579.
 */
const NATIVE_HTTP_METHODS = new Set(['PROPFIND', 'REPORT']);

/**
 * Whether plugin HTTP runs in a native Capacitor context. Injectable so tests
 * can exercise the native-reroute branch without a device.
 */
export const PLUGIN_HTTP_IS_NATIVE = new InjectionToken<boolean>(
  'PLUGIN_HTTP_IS_NATIVE',
  {
    providedIn: 'root',
    factory: () => IS_NATIVE_PLATFORM,
  },
);

/** The native HTTP executor used for WebDAV verbs. Injectable for test override. */
export const PLUGIN_HTTP_NATIVE_EXECUTOR = new InjectionToken<NativeHttpExecutor>(
  'PLUGIN_HTTP_NATIVE_EXECUTOR',
  { providedIn: 'root', factory: () => APP_WEBDAV_NATIVE_HTTP },
);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '0.0.0.0',
  'metadata.google.internal',
]);

// Cloud metadata endpoints that must ALWAYS be blocked, even when allowPrivateNetwork is true
const ALLOWED_HTTP_METHODS = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'PROPFIND',
  'REPORT',
  'MKCALENDAR',
  'PROPPATCH',
]);

const CLOUD_METADATA_HOSTNAMES = new Set([
  '169.254.169.254', // AWS/Azure instance metadata
  'metadata.google.internal', // GCP instance metadata
  'fd00:ec2::254', // AWS IMDSv2 IPv6
]);

const isPrivateIp = (hostname: string): boolean => {
  // IPv4 private ranges
  if (
    hostname.startsWith('10.') ||
    hostname.startsWith('192.168.') ||
    hostname.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
  ) {
    return true;
  }
  // IPv6 ULA, link-local, loopback, IPv4-mapped
  const lower = hostname.toLowerCase();
  return (
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80') ||
    lower.startsWith('::ffff:')
  );
};

/** What `PluginAPI.request` rejects with on a non-2xx, on every platform. */
const createStatusError = (status: number, error: unknown): Error =>
  Object.assign(new Error(`[PluginHttp] Request failed with status ${status}`), {
    status,
    error,
  });

export interface PluginHttpHelperOpts {
  allowPrivateNetwork?: boolean;
  /**
   * Refuse to follow HTTP redirects (executes via `fetch` with
   * `redirect: 'error'`). Set for `PluginAPI.request`: only the initial URL is
   * allowlist/SSRF-checked, and `HttpClient`/XHR would auto-follow a 3xx to an
   * unchecked host (e.g. a declared host bouncing to a private/metadata IP).
   * Blocking redirects closes that SSRF-escalation hole. Default false, so
   * issue-provider HTTP keeps its existing `HttpClient` behavior unchanged.
   *
   * Notes:
   * - Blocks ALL redirects, including benign same-host ones (http→https,
   *   trailing-slash). APIs that rely on redirects must be called at their
   *   final URL. (Manual per-hop re-validation isn't possible on the web:
   *   cross-origin `Location` is opaque to `fetch`.)
   * - Web/desktop only. On native (Capacitor), `CapacitorHttp` patches `fetch`
   *   and ignores `redirect`/`signal`, so the caller falls back to the
   *   `HttpClient` path there; native retains the documented redirect limitation.
   */
  blockRedirects?: boolean;
}

@Injectable({ providedIn: 'root' })
export class PluginHttpService {
  private _http = inject(HttpClient);
  private _isNativePlatform = inject(PLUGIN_HTTP_IS_NATIVE);
  private _nativeHttp = inject(PLUGIN_HTTP_NATIVE_EXECUTOR);

  createHttpHelper(
    getHeaders: () => Record<string, string> | Promise<Record<string, string>>,
    opts?: PluginHttpHelperOpts,
  ): PluginHttp {
    const allowPrivateNetwork = opts?.allowPrivateNetwork ?? false;
    const blockRedirects = opts?.blockRedirects ?? false;
    const doRequest = <T>(
      method: string,
      url: string,
      body?: unknown,
      options?: PluginHttpOptions,
    ): Promise<T> =>
      this._request<T>(
        method,
        url,
        body,
        options,
        getHeaders,
        allowPrivateNetwork,
        blockRedirects,
      );
    return {
      get: <T>(url: string, options?: PluginHttpOptions) =>
        doRequest<T>('GET', url, undefined, options),
      post: <T>(url: string, body: unknown, options?: PluginHttpOptions) =>
        doRequest<T>('POST', url, body, options),
      put: <T>(url: string, body: unknown, options?: PluginHttpOptions) =>
        doRequest<T>('PUT', url, body, options),
      patch: <T>(url: string, body: unknown, options?: PluginHttpOptions) =>
        doRequest<T>('PATCH', url, body, options),
      delete: <T>(url: string, options?: PluginHttpOptions) =>
        doRequest<T>('DELETE', url, undefined, options),
      request: <T>(
        method: string,
        url: string,
        body?: unknown,
        options?: PluginHttpOptions,
      ) => doRequest<T>(method, url, body, options),
    };
  }

  private async _request<T>(
    method: string,
    url: string,
    body: unknown | undefined,
    options: PluginHttpOptions | undefined,
    getHeaders: () => Record<string, string> | Promise<Record<string, string>>,
    allowPrivateNetwork: boolean,
    blockRedirects: boolean,
  ): Promise<T> {
    const upperMethod = method.toUpperCase();
    if (!ALLOWED_HTTP_METHODS.has(upperMethod)) {
      throw new Error(`[PluginHttp] HTTP method not allowed: ${method}`);
    }
    this._validateUrl(url, allowPrivateNetwork);

    const authHeaders = await Promise.resolve(getHeaders());
    const mergedHeaders = { ...options?.headers, ...authHeaders };

    // Redirect-blocking path (PluginAPI.request): only the initial URL was
    // allowlist/SSRF-checked above, so a followed 3xx would reach an unchecked
    // host. fetch(redirect:'error') rejects on any redirect instead of chasing
    // it. Web/desktop only: on native, Capacitor's CapacitorHttp patches fetch
    // and ignores `redirect`/`signal`, so we fall through to the HttpClient path
    // (still bounded by the rxjs timeout below). Native keeps the documented
    // redirect limitation — no worse than before this option existed.
    if (blockRedirects && !this._isNativePlatform) {
      return this._requestNoRedirect<T>(upperMethod, url, body, options, mergedHeaders);
    }

    // On-device, route WebDAV/CalDAV verbs through the native OkHttp/URLSession
    // executor — Capacitor's CapacitorHttp would otherwise reject them via
    // Android's HttpURLConnection. See issue #8558.
    if (this._isNativePlatform && NATIVE_HTTP_METHODS.has(upperMethod)) {
      return this._requestViaNativeHttp<T>(
        upperMethod,
        url,
        body,
        options,
        mergedHeaders,
      );
    }

    let params = new HttpParams();
    if (options?.params) {
      for (const [k, v] of Object.entries(options.params)) {
        params = params.set(k, v);
      }
    }

    const timeoutMs = Math.min(
      Math.max(options?.timeout ?? DEFAULT_TIMEOUT, MIN_TIMEOUT),
      MAX_TIMEOUT,
    );

    const responseType = options?.responseType === 'text' ? 'text' : 'json';

    const obs$ = this._http
      .request(upperMethod, url, {
        body,
        headers: new HttpHeaders(mergedHeaders),
        params,
        responseType,
      })
      .pipe(timeout(timeoutMs));

    try {
      return (await firstValueFrom(obs$)) as T;
    } catch (e) {
      // PluginAPI.request on native: an HttpErrorResponse is no `Error`, so the
      // iframe bridge would pass it on as "Unknown error", without the status.
      throw blockRedirects && e instanceof HttpErrorResponse
        ? createStatusError(e.status, e.error)
        : e;
    }
  }

  /**
   * Issue a request through the native HTTP executor (OkHttp on Android,
   * URLSession on iOS). Returns text verbatim; on non-2xx it rejects with an
   * error carrying `.status`, mirroring `HttpClient`'s `HttpErrorResponse` so
   * plugin status checks (e.g. 404 on delete, 429/503 retry) behave identically.
   *
   * Note: `options.timeout` is not honored here — the native executor uses its
   * own fixed timeout (~30s). The CalDAV todos plugin asks 120 s for its REPORTs,
   * so a very large calendar on a slow server can still time out on mobile.
   */
  private async _requestViaNativeHttp<T>(
    method: string,
    url: string,
    body: unknown,
    options: PluginHttpOptions | undefined,
    headers: Record<string, string>,
  ): Promise<T> {
    let finalUrl = url;
    if (options?.params && Object.keys(options.params).length) {
      const withParams = new URL(url);
      for (const [k, v] of Object.entries(options.params)) {
        withParams.searchParams.set(k, v);
      }
      finalUrl = withParams.toString();
    }

    const data =
      body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body);

    const res = await this._nativeHttp({
      url: finalUrl,
      method,
      headers,
      data,
      responseType: options?.responseType === 'text' ? 'text' : 'json',
    });

    if (res.status < 200 || res.status >= 300) {
      throw Object.assign(
        new Error(`[PluginHttp] Request failed with status ${res.status}`),
        { status: res.status },
      );
    }

    if (options?.responseType === 'text') {
      return (typeof res.data === 'string' ? res.data : String(res.data ?? '')) as T;
    }
    // Default responseType is 'json'; the native executor returns text, so parse
    // it here to match the HttpClient path. Fall back to the raw text if it
    // isn't valid JSON (e.g. an empty body).
    if (typeof res.data === 'string') {
      try {
        return (res.data ? JSON.parse(res.data) : null) as T;
      } catch {
        return res.data as T;
      }
    }
    return res.data as T;
  }

  /**
   * Execute via `fetch` with `redirect: 'error'` so a 3xx is refused rather than
   * followed to an unchecked host. Reproduces the `HttpClient` contract callers
   * depend on: query params, timeout (via `AbortController`), text/json parsing,
   * and — critically — a non-2xx rejects with an error carrying `.status` and
   * `.error` (the parsed body), matching `HttpErrorResponse`.
   *
   * Trade-off: `fetch` bypasses Angular's `HTTP_INTERCEPTORS`, so this path does NOT
   * get `NetworkRetryInterceptorService`'s single status-0 retry (WebView socket
   * warm-up after Android/Electron resume) that the `HttpClient` paths keep. This is
   * inherent to the redirect requirement — XHR/`HttpClient` cannot do `redirect: 'error'`.
   */
  private async _requestNoRedirect<T>(
    method: string,
    url: string,
    body: unknown,
    options: PluginHttpOptions | undefined,
    headers: Record<string, string>,
  ): Promise<T> {
    let finalUrl = url;
    if (options?.params && Object.keys(options.params).length) {
      const withParams = new URL(url);
      for (const [k, v] of Object.entries(options.params)) {
        withParams.searchParams.set(k, v);
      }
      finalUrl = withParams.toString();
    }

    const timeoutMs = Math.min(
      Math.max(options?.timeout ?? DEFAULT_TIMEOUT, MIN_TIMEOUT),
      MAX_TIMEOUT,
    );
    const isText = options?.responseType === 'text';

    // Only JSON-serialize plain objects/arrays. fetch handles string / FormData /
    // Blob / URLSearchParams / ArrayBuffer(View) bodies natively — stringifying
    // those would corrupt them (a regression vs the HttpClient path).
    const isStructuredBody =
      typeof body === 'string' ||
      body instanceof FormData ||
      body instanceof Blob ||
      body instanceof URLSearchParams ||
      body instanceof ArrayBuffer ||
      ArrayBuffer.isView(body);
    const isJsonBody = body != null && !isStructuredBody;
    const requestBody: BodyInit | undefined =
      body == null ? undefined : isJsonBody ? JSON.stringify(body) : (body as BodyInit);

    // HttpClient auto-sets Content-Type: application/json for object bodies; fetch
    // does not, so mirror it (only for the JSON case, and without clobbering a
    // caller-supplied content type — never for FormData/Blob/etc).
    const outHeaders: Record<string, string> = { ...headers };
    if (
      isJsonBody &&
      !Object.keys(outHeaders).some((h) => h.toLowerCase() === 'content-type')
    ) {
      outHeaders['Content-Type'] = 'application/json';
    }

    // The timer must cover the whole exchange, including the body read — clearing
    // it as soon as headers arrive would let a slow-drip body stall forever.
    // Aborting also cancels an in-flight body read.
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    let res: Response;
    let rawText: string;
    try {
      res = await fetch(finalUrl, {
        method,
        headers: outHeaders,
        body: requestBody,
        redirect: 'error',
        signal: controller.signal,
      });
      rawText = await res.text();
    } catch (e) {
      // A refused redirect (redirect:'error') and a genuine network failure both
      // surface as a TypeError here; a timeout surfaces as an abort. Fail closed
      // either way — a redirect is never silently followed.
      if (timedOut) {
        throw new Error(`[PluginHttp] request timed out after ${timeoutMs}ms`);
      }
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`[PluginHttp] request failed: ${msg}`);
    } finally {
      clearTimeout(timer);
    }

    let parsed: unknown = rawText;
    if (!isText) {
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = rawText;
      }
    }

    if (res.status < 200 || res.status >= 300) {
      throw createStatusError(res.status, parsed);
    }

    return parsed as T;
  }

  private _validateUrl(url: string, allowPrivateNetwork: boolean): void {
    // Omit URLs, schemes, and private hosts from errors — log history is exportable.
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('[PluginHttp] Invalid URL');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('[PluginHttp] Unsupported URL scheme');
    }
    // Strip brackets from IPv6 addresses (URL.hostname may include them)
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '');

    // Always block cloud metadata endpoints (SSRF protection), even when allowPrivateNetwork is true
    if (CLOUD_METADATA_HOSTNAMES.has(hostname.toLowerCase())) {
      throw new Error(
        `[PluginHttp] Requests to cloud metadata endpoints are not allowed: ${hostname}`,
      );
    }

    if (!allowPrivateNetwork) {
      if (BLOCKED_HOSTNAMES.has(hostname) || isPrivateIp(hostname)) {
        throw new Error(
          '[PluginHttp] Requests to private/local networks are not allowed',
        );
      }
    }
  }
}

import { Capacitor, CapacitorHttp, HttpOptions, HttpResponse } from '@capacitor/core';
import { APP_WEB_FETCH } from '../../../op-log/sync-providers/platform/app-web-fetch';
import { toCapacitorHttpOptions } from '../../../op-log/sync-providers/platform/capacitor-http-options';
import { IS_IOS_NATIVE } from '../../../util/is-native-platform';
import { SyncLog } from '../../../core/log';
import { IS_ANDROID_WEB_VIEW } from '../../../util/is-android-web-view';

/**
 * Browser sign-in of a new device against a SuperSync server
 * (`packages/super-sync-server/src/connect/`): the app creates a request, the
 * user approves it in the browser, and the app's next poll receives a normal
 * account token, once.
 */

export type ConnectPlatform = 'android' | 'ios' | 'mac' | 'windows' | 'linux' | 'web';

export interface ConnectRequest {
  requestId: string;
  pollSecret: string;
  matchCode: string;
  pollIntervalMs: number;
}

export type ConnectPollAnswer =
  | { status: 'pending' | 'denied' | 'expired' }
  | { status: 'approved'; token: string }
  | { status: 'slow-down'; retryAfterMs: number };

export type SignInOutcome =
  | { kind: 'approved'; token: string }
  | { kind: 'denied' | 'expired' | 'cancelled' };

/** The server can't sign in from the app (older or own server): set up by hand. */
export class ConnectUnsupportedError extends Error {
  override name = 'ConnectUnsupportedError';
}

/** The server answered the sign-in request, but refused it (e.g. 400, 403, 429). */
export class ConnectHttpError extends Error {
  override name = 'ConnectHttpError';

  constructor(readonly status: number) {
    super(`Sign-in request failed: HTTP ${status}`);
  }
}

// The server's pattern; the id goes into a URL.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const DEFAULT_POLL_INTERVAL_MS = 3000;
const MAX_POLL_DELAY_MS = 60_000;
// Requests live 10 minutes and the server's 'expired' answer normally ends the
// wait first; this bound only matters while the server can't be reached. Not
// taken from the server's expiresAt, because device clocks drift.
export const MAX_SIGN_IN_WAIT_MS = 11 * 60 * 1000;
export const NATIVE_CONNECT_TIMEOUT_MS = 10_000;
export const NATIVE_READ_TIMEOUT_MS = 30_000;

/** The page the browser opens; the server's index page has a Connect mode. */
export const connectLink = (baseUrl: string, requestId: string): string =>
  `${baseUrl}/?r=${requestId}`;

interface ConnectResponse {
  status: number;
  /** Parsed JSON body; null when it isn't JSON. */
  body: unknown;
  retryAfter: string | null;
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** POST `body` as JSON, or GET when there is none. */
const webRequestJson = async (url: string, body?: object): Promise<ConnectResponse> => {
  const res = await APP_WEB_FETCH()(url, {
    method: body ? 'POST' : 'GET',
    // eslint-disable-next-line @typescript-eslint/naming-convention
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return {
    status: res.status,
    body: parseJson(await res.text()),
    retryAfter: res.headers.get('Retry-After'),
  };
};

/** Seam for tests: Capacitor's plugin proxy can't be spied on. */
export const connectNativeHttp = {
  request: (opts: HttpOptions): Promise<HttpResponse> =>
    CapacitorHttp.request(toCapacitorHttpOptions(opts, IS_IOS_NATIVE)),
};

const nativeRequestJson = async (
  url: string,
  body?: object,
): Promise<ConnectResponse> => {
  const res = await connectNativeHttp.request({
    url,
    method: body ? 'POST' : 'GET',
    // eslint-disable-next-line @typescript-eslint/naming-convention
    headers: body ? { 'Content-Type': 'application/json' } : {},
    data: body ? JSON.stringify(body) : undefined,
    connectTimeout: NATIVE_CONNECT_TIMEOUT_MS,
    readTimeout: NATIVE_READ_TIMEOUT_MS,
  });
  const headers = res.headers ?? {};
  const retryKey = Object.keys(headers).find((k) => k.toLowerCase() === 'retry-after');
  return {
    status: res.status,
    // CapacitorHttp parses JSON bodies itself and returns other bodies as text.
    body: typeof res.data === 'string' ? parseJson(res.data) : (res.data ?? null),
    retryAfter: retryKey ? headers[retryKey] : null,
  };
};

// The server's CORS list only has the web app, so the native apps' WebView
// origin (https://localhost) must not use fetch (#11740), like the provider.
const requestJson = (url: string, body?: object): Promise<ConnectResponse> =>
  Capacitor.isNativePlatform() || IS_ANDROID_WEB_VIEW
    ? nativeRequestJson(url, body)
    : webRequestJson(url, body);

const isOk = (status: number): boolean => status >= 200 && status < 300;

const clampDelay = (ms: number): number =>
  Math.min(MAX_POLL_DELAY_MS, Math.max(1000, ms));

const parseConnectRequest = (body: unknown): ConnectRequest => {
  const b = (body ?? {}) as Record<string, unknown>;
  if (
    typeof b.requestId !== 'string' ||
    !REQUEST_ID_PATTERN.test(b.requestId) ||
    typeof b.pollSecret !== 'string' ||
    typeof b.matchCode !== 'string'
  ) {
    throw new ConnectUnsupportedError('Unexpected sign-in answer');
  }
  const interval = typeof b.pollIntervalMs === 'number' ? b.pollIntervalMs : NaN;
  return {
    requestId: b.requestId,
    pollSecret: b.pollSecret,
    matchCode: b.matchCode,
    pollIntervalMs: clampDelay(
      Number.isFinite(interval) ? interval : DEFAULT_POLL_INTERVAL_MS,
    ),
  };
};

export const createConnectRequest = async (
  baseUrl: string,
  device: { deviceName: string; platform: ConnectPlatform },
): Promise<ConnectRequest> => {
  const res = await requestJson(`${baseUrl}/api/connect/requests`, device);
  // 404: the server predates browser sign-in. 5xx: it was updated without its
  // database migration. Manual setup works on both.
  if (res.status === 404 || res.status >= 500) {
    throw new ConnectUnsupportedError(`HTTP ${res.status}`);
  }
  if (!isOk(res.status)) {
    throw new ConnectHttpError(res.status);
  }
  // A proxy or another app at that address may answer with HTML.
  return parseConnectRequest(res.body);
};

const parsePollAnswer = (body: unknown): ConnectPollAnswer => {
  const { status, token } = (body ?? {}) as { status?: unknown; token?: unknown };
  if (status === 'approved' && typeof token === 'string' && token) {
    return { status, token };
  }
  if (status === 'pending' || status === 'denied' || status === 'expired') {
    return { status };
  }
  throw new Error('Unexpected sign-in poll answer');
};

/** Seconds from a Retry-After header; 0 when missing (a browser hides it without CORS exposure). */
const retryAfterMs = (header: string | null): number => {
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
};

export const pollConnectRequest = async (
  baseUrl: string,
  request: ConnectRequest,
): Promise<ConnectPollAnswer> => {
  const res = await requestJson(
    `${baseUrl}/api/connect/requests/${request.requestId}/poll`,
    {
      pollSecret: request.pollSecret,
    },
  );
  if (res.status === 429) {
    return {
      status: 'slow-down',
      retryAfterMs: retryAfterMs(res.retryAfter),
    };
  }
  if (!isOk(res.status)) {
    throw new Error(`Sign-in poll failed: HTTP ${res.status}`);
  }
  return parsePollAnswer(res.body);
};

export interface PollLoopDeps {
  poll: () => Promise<ConnectPollAnswer>;
  wait: (ms: number) => Promise<void>;
  now: () => number;
  isCancelled: () => boolean;
}

// A dropped connection or a server hiccup must not end a sign-in the user is
// still finishing in the browser; the next poll simply tries again.
const keepWaiting = (e: unknown): ConnectPollAnswer => {
  SyncLog.warn('SuperSync sign-in poll failed, trying again', {
    name: e instanceof Error ? e.name : typeof e,
  });
  return { status: 'pending' };
};

/** Polls until the browser approves, denies or the request runs out. */
export const waitForApproval = async (
  pollIntervalMs: number,
  deps: PollLoopDeps,
): Promise<SignInOutcome> => {
  const deadline = deps.now() + MAX_SIGN_IN_WAIT_MS;
  let delayMs = pollIntervalMs;
  while (deps.now() < deadline) {
    await deps.wait(delayMs);
    if (deps.isCancelled()) return { kind: 'cancelled' };
    const answer = await deps.poll().catch(keepWaiting);
    // A claimed token after Cancel stays unused; it is stored nowhere.
    if (deps.isCancelled()) return { kind: 'cancelled' };
    if (answer.status === 'approved') return { kind: 'approved', token: answer.token };
    if (answer.status === 'denied' || answer.status === 'expired') {
      return { kind: answer.status };
    }
    delayMs =
      answer.status === 'slow-down'
        ? clampDelay(Math.max(answer.retryAfterMs, delayMs * 2))
        : pollIntervalMs;
  }
  return { kind: 'expired' };
};

// Same shape the server accepts for PLAINSPACE_URL: the app builds
// `{host}/api/...` and `{host}/{slug}` from it.
const HTTPS_ORIGIN = /^https:\/\/[^/?#\s@]+$/i;

/**
 * The sign-in dialog sends the user's email to this host, so only a public
 * https origin counts: no userinfo trick (`https://plainspace.org@evil`), IP
 * literal, `localhost` or single-label intranet name. Returns the normalised
 * origin, or null.
 */
export const toPublicHttpsOrigin = (value: unknown): string | null => {
  if (typeof value !== 'string' || !HTTPS_ORIGIN.test(value)) {
    return null;
  }
  let host: string;
  let origin: string;
  try {
    ({ hostname: host, origin } = new URL(value));
  } catch {
    return null;
  }
  const isIpLiteral = host.startsWith('[') || /^[\d.]+$/.test(host);
  const isLocal = host === 'localhost' || host.endsWith('.localhost');
  return !host.includes('.') || isIpLiteral || isLocal ? null : origin;
};

/**
 * What a SuperSync server says about a Plainspace next to it. `none` is a real
 * answer (none runs there, or an older server); `unreachable` means we don't
 * know, so the caller should not treat it as "use plainspace.org".
 */
export type AdvertisedPlainspace =
  | { kind: 'advertised'; url: string }
  | { kind: 'none' }
  | { kind: 'unreachable' };

/**
 * Asks the SuperSync server which Plainspace runs next to it (self-host
 * stack). Never throws.
 */
export const fetchAdvertisedPlainspaceUrl = async (
  baseUrl: string,
): Promise<AdvertisedPlainspace> => {
  // Over plain http anyone on the network path could swap the answer.
  if (!baseUrl.startsWith('https://')) {
    return { kind: 'none' };
  }
  try {
    const res = await requestJson(`${baseUrl}/api/server-info`);
    // Only SuperSync's own JSON counts as an answer: Fastify's JSON 404 from an
    // older server without the endpoint, or the server-info reply, which
    // always carries the key. Text 404s (Traefik with a stopped container),
    // 5xx, rate limits and captive portals say nothing about Plainspace.
    const body = res.body as Record<string, unknown> | null;
    const isJson = typeof body === 'object' && body !== null;
    if (res.status === 404 && isJson) {
      return { kind: 'none' };
    }
    if (!isOk(res.status) || !isJson || !('plainspaceUrl' in body)) {
      return { kind: 'unreachable' };
    }
    const url = toPublicHttpsOrigin(body.plainspaceUrl);
    return url ? { kind: 'advertised', url } : { kind: 'none' };
  } catch (e) {
    // Expected for unreachable or offline servers; only the kind is logged.
    SyncLog.warn('SuperSync server info unavailable', (e as Error)?.name);
    return { kind: 'unreachable' };
  }
};

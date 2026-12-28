/**
 * Suggested default base URL for hosts that target the
 * Super-Productivity-hosted SuperSync server. This is a hint for the
 * host application — the package itself never falls back to this URL
 * implicitly. Hosts that point at a different server simply ignore
 * this constant and supply their own `defaultBaseUrl` via
 * `SuperSyncDeps`.
 */
export const SUPER_SYNC_DEFAULT_BASE_URL = 'https://sync.super-productivity.com';

/**
 * Stable runtime identifier for the SuperSync provider. The string
 * literal (not an enum) keeps the package free of app-level enums
 * while remaining structurally compatible with `SyncProviderId.SuperSync`
 * on the app side.
 */
export const PROVIDER_ID_SUPER_SYNC = 'SuperSync' as const;

export interface SuperSyncPrivateCfg {
  /** Encryption key (length-only redacted at storage; never logged). */
  encryptKey?: string;
  /**
   * Base URL of the SuperSync server. When empty/undefined, the
   * provider falls back to the host-supplied `defaultBaseUrl` from
   * `SuperSyncDeps` — not to any package-level constant.
   */
  baseUrl?: string;
  /** JWT access token for authentication. */
  accessToken: string;
  /** Optional refresh token for token renewal. */
  refreshToken?: string;
  /** Token expiration timestamp (Unix ms). */
  expiresAt?: number;
  /** Whether E2E encryption is enabled for operation payloads. */
  isEncryptionEnabled?: boolean;
  /**
   * Experimental per-device opt-in for live tracking presence over the
   * SuperSync WebSocket (header chip, Android notification, remote stop).
   * Stored here rather than in the synced global config so each device
   * opts in independently — it is never uploaded or shared across devices.
   */
  isTrackingPresenceEnabled?: boolean;
  /**
   * Optional per-device name announced with tracking presence ("Tracking on
   * Work laptop") so two desktops can be told apart. Same per-device store
   * as the opt-in above: never uploaded, only relayed inside presence frames
   * (E2E-encrypted when sync encryption is on). Empty = platform default.
   */
  deviceName?: string;
}

/**
 * One device syncing a SuperSync account, as listed by `GET /api/sync/devices`.
 *
 * Carries no name or user agent by design — see `DeviceService.listDevices` on
 * the server. Devices are told apart by the platform prefix of `clientId`
 * (`E_`/`A_`/`I_`/`B_`) plus their activity timestamps.
 */
export interface SuperSyncDeviceInfo {
  clientId: string;
  /** Unix ms of the device's last sync activity (upload or download). */
  lastSeenAt: number;
}

/**
 * Named differently from shared-schema's `SuperSyncDevicesResponse` on
 * purpose: this package cannot import shared-schema (validator-port
 * boundary), and identical twin names across the two packages invite
 * silently importing the wrong one.
 */
export interface SuperSyncDeviceListResponse {
  devices: SuperSyncDeviceInfo[];
}

/**
 * Validated result of `POST /api/replace-token`: a fresh JWT for the calling
 * client. Issuing it bumps the account-wide `tokenVersion`, which signs out
 * every other device (they get 401s on their next sync). Deliberately not
 * named like shared-schema's response type — see `SuperSyncDeviceListResponse`.
 */
export interface SuperSyncReplaceTokenResult {
  token: string;
}

/** One sealed capture leased to this device by `POST /api/capture/claim`. */
export interface SuperSyncCaptureItemInfo {
  itemId: string;
  /** The task id to create; stable while this device holds the lease. */
  taskId: string;
  /** Sealed to the account's capture key; open with sync-core `openCapture`. */
  ciphertext: string;
  createdAt: number;
}

/**
 * `no_key`: the server has no active key; `key_mismatch`: it holds another
 * key than the one claimed with; `unsupported`: the server has no capture
 * routes (client-side, from a 404). Any status this client does not know is
 * passed through and treated as "nothing to import".
 */
export interface SuperSyncCaptureClaimResult {
  status: string;
  items?: SuperSyncCaptureItemInfo[];
}

/** A connected assistant, as listed in settings. */
export interface SuperSyncCaptureGrantInfo {
  id: string;
  clientName: string;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number;
  /** Captures from this assistant no device has imported yet. */
  pendingCount: number;
  /** What it may do besides adding tasks; absent or null: nothing. */
  access?: SuperSyncAssistantAccess | null;
}

export type SuperSyncAssistantAccess = 'read' | 'change';

/** Lets a new connection read: the key of the account's copy, which the server never stores open. */
export interface SuperSyncAssistantGrant {
  access: SuperSyncAssistantAccess;
  key: string;
  keyId: string;
}

/** The locked copy, or a later part of it, with what came of assistants' requests. */
export interface SuperSyncAssistantCopy {
  keyId: string;
  deviceId: string;
  base: string;
  part: number;
  seq: number;
  included: string[];
  /** Those of them that are not uploaded yet. */
  pending: string[];
  live: string;
  archives: Record<string, string>;
  prints: Record<string, string>;
  done: { id: string; locked: string }[];
}

export interface SuperSyncAssistantClaim {
  requests: { id: string; locked: string; isAgain: boolean; isElsewhere: boolean }[];
  /** How long this device has the requests for itself. */
  leaseMs: number;
  /** The copy lacks something. */
  isBehind: boolean;
  /** Is there a connection that may read? */
  isWanted: boolean;
}

export interface SuperSyncCaptureGrantList {
  grants: SuperSyncCaptureGrantInfo[];
  /** Pending captures no listed grant counts (Android shares); absent on older servers. */
  otherPendingCount?: number;
  /** The server lets connections read and change tasks; absent on older servers. */
  isFullAccessOffered?: boolean;
}

/**
 * @invariant `token` is shown to the user once and never stored or logged.
 */
export interface SuperSyncCaptureTokenResult {
  token: string;
  grant: SuperSyncCaptureGrantInfo;
}

/** `disabled`: the user switched capture off; only a new key re-enables it. */
export type SuperSyncCaptureKeyResult = 'registered' | 'unchanged' | 'disabled';

/**
 * Structural typing surface for callers that need WebSocket connection
 * parameters from a SuperSync provider. The bundled `SuperSyncProvider`
 * implements this interface, but callers should type against the
 * interface (or use `isSuperSyncWebSocketAccess`) rather than the
 * concrete class — that lets alternate providers expose the same
 * capability without an `instanceof` coupling on the host.
 *
 * @invariant Callers MUST NOT log the returned `accessToken`.
 */
export interface SuperSyncWebSocketAccess {
  getWebSocketParams(): Promise<{
    baseUrl: string;
    accessToken: string;
  } | null>;
  /**
   * Trades the account token (sent as a header) for a short-lived, single-use
   * ticket to put in the WebSocket URL instead of the token, so no long-lived
   * credential lands in proxy access logs (#10660, #8343). Resolves `null` when
   * the server predates tickets (404); the caller then uses the token as
   * before. Optional so providers without it keep satisfying the interface.
   *
   * @invariant Callers MUST NOT log the returned ticket.
   */
  getWebSocketTicket?(clientId: string): Promise<string | null>;
}

/**
 * Structural type guard for `SuperSyncWebSocketAccess`. Use this on the
 * host side instead of `instanceof SuperSyncProvider` so the bundled
 * concrete class is not a load-bearing import in WebSocket plumbing.
 */
export const isSuperSyncWebSocketAccess = (
  value: unknown,
): value is SuperSyncWebSocketAccess => {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { getWebSocketParams?: unknown }).getWebSocketParams === 'function'
  );
};

/** Short-lived, single-use code displayed only in settings. Never persisted. */
export interface SuperSyncCaptureConnectCodeResult {
  code: string;
  expiresAt: number;
}

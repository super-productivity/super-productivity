import { Injectable, inject, signal, OnDestroy } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { SyncLog } from '../../core/log';
import { CLIENT_ID_PROVIDER } from '../util/client-id.provider';
import { getAppSemver } from '../../util/get-app-version-str';
import type { SuperSyncWebSocketAccess } from '@sp/sync-providers/super-sync';
import {
  AuthFailSPError,
  ClientUpdateRequiredSPError,
  MissingCredentialsSPError,
} from '../core/errors/sync-errors';

/** Provides `getWebSocketTicket`; providers without it get the token in the URL. */
export type WsTicketSource = Pick<SuperSyncWebSocketAccess, 'getWebSocketTicket'>;

interface ConnectParams {
  baseUrl: string;
  accessToken: string;
  ticketSource?: WsTicketSource;
  /** Set once the server answered 404 to the ticket request. */
  isTicketUnsupported?: boolean;
}

export interface NewOpsNotification {
  latestSeq: number;
}

/**
 * Ephemeral tracking-presence message relayed by the server between this
 * user's devices. `payload` is the opaque string minted by the producing
 * client (E2E-encrypted when encryption is on) — parsing/decrypting is the
 * TrackingPresenceService's job, not this transport's.
 */
export type PresenceWsMessage =
  | {
      kind: 'state';
      payload: string;
      /** Server-assigned per-user ordinal. */
      ordinal: number;
      /** False when the producing device's socket is gone. */
      producerConnected: boolean;
    }
  | { kind: 'cmd'; payload: string };

interface WsMessage {
  type: string;
  latestSeq?: number;
  timestamp?: number;
  payload?: unknown;
  ordinal?: number;
  producerConnected?: boolean;
}

const MIN_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 60_000;
const MAX_RECONNECT_ATTEMPTS = 50;
const JITTER_FACTOR = 0.1;
/** Must be greater than server ping interval (30s) */
const HEARTBEAT_TIMEOUT_MS = 45_000;
/**
 * Close code indicating auth failure - do not reconnect. Wire contract: the
 * server sends 4003 both on upgrade rejection (`websocket.routes.ts`) and on
 * token revocation (`TOKEN_REVOKED_CLOSE_CODE` in
 * `websocket-connection.service.ts`) — keep the three sites in step.
 */
const AUTH_FAILURE_CLOSE_CODE = 4003;
/** Close code indicating the server-side per-user connection limit is reached */
const TOO_MANY_CONNECTIONS_CLOSE_CODE = 4008;
/**
 * Close code sent on the OLD socket when a newer socket with the same clientId
 * connects (server-side dedup). clientId is per-origin (IndexedDB), so multiple
 * browser tabs share one. Auto-reconnecting here would kick the other tab, which
 * would reconnect and kick us, in a 1Hz ping-pong loop. Skip reconnect and let
 * the next sync trigger (visibility, online, user activity, or a local edit)
 * re-establish the WS — SuperSync has no wall-clock periodic timer, so an idle
 * tab stays disconnected until activity, which is fine for a background tab.
 */
const REPLACED_BY_NEWER_CLOSE_CODE = 4009;

@Injectable({
  providedIn: 'root',
})
export class SuperSyncWebSocketService implements OnDestroy {
  private _clientIdProvider = inject(CLIENT_ID_PROVIDER);

  readonly isConnected = signal(false);

  private readonly _assistantRequest$ = new Subject<void>();
  /** An assistant asked for something that an open app has to carry out. */
  readonly assistantRequest$ = this._assistantRequest$.asObservable();
  private _newOpsNotification$ = new Subject<NewOpsNotification>();
  readonly newOpsNotification$: Observable<NewOpsNotification> =
    this._newOpsNotification$.asObservable();

  private _presenceMessage$ = new Subject<PresenceWsMessage>();
  readonly presenceMessage$: Observable<PresenceWsMessage> =
    this._presenceMessage$.asObservable();

  private _ws: WebSocket | null = null;
  private _reconnectAttempts = 0;
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private _isIntentionalClose = false;
  private _currentParams: ConnectParams | null = null;
  private _connectingPromise: Promise<void> | null = null;
  /** Bumped on every disconnect/_startConnect so an in-flight _connect can detect supersession. */
  private _connectGeneration = 0;

  async connect(
    baseUrl: string,
    accessToken: string,
    ticketSource?: WsTicketSource,
  ): Promise<void> {
    if (
      this._currentParams?.baseUrl === baseUrl &&
      this._currentParams.accessToken === accessToken
    ) {
      // An in-flight connect with the same params: share its promise so we don't
      // open a duplicate socket while it is still awaiting clientId/handshake.
      if (this._connectingPromise) {
        return this._connectingPromise;
      }
      if (
        this._ws &&
        (this._ws.readyState === WebSocket.CONNECTING ||
          this._ws.readyState === WebSocket.OPEN)
      ) {
        return;
      }
    }

    // Disconnect existing connection first
    this.disconnect();
    this._isIntentionalClose = false;
    this._reconnectAttempts = 0;
    this._currentParams = { baseUrl, accessToken, ticketSource };

    await this._startConnect(this._currentParams);
  }

  disconnect(): void {
    this._isIntentionalClose = true;
    this._currentParams = null;
    this._connectingPromise = null;
    this._connectGeneration++;
    this._clearReconnectTimer();
    this._clearHeartbeatTimer();

    if (this._ws) {
      try {
        this._ws.close(1000, 'Client disconnect');
      } catch (err) {
        SyncLog.warn('SuperSyncWebSocketService: Error closing WebSocket', err);
      }
      this._ws = null;
    }
    this.isConnected.set(false);
  }

  ngOnDestroy(): void {
    this.disconnect();
    this._newOpsNotification$.complete();
    this._presenceMessage$.complete();
  }

  private _startConnect(params: ConnectParams): Promise<void> {
    const generation = ++this._connectGeneration;
    const connecting = this._connect(params, generation).finally(() => {
      if (this._connectingPromise === connecting) {
        this._connectingPromise = null;
      }
    });
    this._connectingPromise = connecting;
    return connecting;
  }

  private async _connect(params: ConnectParams, generation: number): Promise<void> {
    const clientId = await this._clientIdProvider.loadClientId();
    if (!clientId) {
      SyncLog.warn('SuperSyncWebSocketService: No clientId available, cannot connect');
      return;
    }

    // A later disconnect()/_startConnect() bumped the generation while we awaited
    // the clientId — bail before creating an orphan socket.
    if (this._connectGeneration !== generation) {
      SyncLog.log('SuperSyncWebSocketService: Connect superseded before socket creation');
      return;
    }

    let authQuery = `token=${encodeURIComponent(params.accessToken)}`;
    if (params.ticketSource?.getWebSocketTicket && !params.isTicketUnsupported) {
      const ticketQuery = await this._getTicketQuery(
        params,
        params.ticketSource,
        clientId,
      );
      if (ticketQuery === null || this._connectGeneration !== generation) {
        return;
      }
      authQuery = ticketQuery ?? authQuery;
    }

    // Convert http(s) to ws(s)
    const wsUrl = params.baseUrl
      .replace(/^https:\/\//, 'wss://')
      .replace(/^http:\/\//, 'ws://');
    // The app version goes on the handshake too, like on every HTTP request
    // (client-version-floor.md): a server may gate this route as well.
    const appVersion = getAppSemver();
    const url =
      `${wsUrl}/api/sync/ws?${authQuery}&clientId=${encodeURIComponent(clientId)}` +
      (appVersion ? `&appVersion=${encodeURIComponent(appVersion)}` : '');

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
      this._ws = ws;
    } catch (err) {
      SyncLog.warn('SuperSyncWebSocketService: Failed to create WebSocket', err);
      this._scheduleReconnect();
      return;
    }

    ws.onopen = (): void => {
      if (this._ws !== ws) {
        return;
      }
      SyncLog.log('SuperSyncWebSocketService: Connected');
      this._reconnectAttempts = 0;
      this.isConnected.set(true);
      this._startHeartbeatTimer();
    };

    ws.onmessage = (event: MessageEvent): void => {
      if (this._ws !== ws) {
        return;
      }
      this._resetHeartbeatTimer();
      let msg: WsMessage;
      try {
        msg = JSON.parse(event.data as string);
      } catch {
        SyncLog.warn('SuperSyncWebSocketService: Received non-JSON message, ignoring');
        return;
      }
      try {
        this._handleMessage(msg);
      } catch (err) {
        SyncLog.err('SuperSyncWebSocketService: Error handling message', err);
      }
    };

    ws.onclose = (event: CloseEvent): void => {
      if (this._ws !== ws) {
        return;
      }
      SyncLog.log(
        `SuperSyncWebSocketService: Closed (code=${event.code}, reason=${event.reason})`,
      );
      this._ws = null;
      this.isConnected.set(false);
      this._clearHeartbeatTimer();

      // Don't reconnect on intentional close or auth failure
      if (this._isIntentionalClose) {
        return;
      }
      if (event.code === AUTH_FAILURE_CLOSE_CODE) {
        SyncLog.warn(
          'SuperSyncWebSocketService: Auth failure, not reconnecting. Waiting for re-auth.',
        );
        return;
      }
      if (event.code === TOO_MANY_CONNECTIONS_CLOSE_CODE) {
        SyncLog.warn(
          'SuperSyncWebSocketService: Server connection limit reached, waiting for periodic sync retry.',
        );
        return;
      }
      if (event.code === REPLACED_BY_NEWER_CLOSE_CODE) {
        SyncLog.log(
          'SuperSyncWebSocketService: Replaced by another connection sharing this clientId (likely another tab), waiting for periodic sync retry.',
        );
        return;
      }
      this._scheduleReconnect();
    };

    ws.onerror = (): void => {
      if (this._ws !== ws) {
        return;
      }
      // Error is followed by close event, so reconnection is handled there
      SyncLog.warn('SuperSyncWebSocketService: WebSocket error');
    };
  }

  /**
   * Asks for a fresh single-use ticket for this attempt, so no long-lived
   * credential lands in a reverse proxy's access log (#10660, #8343).
   * Resolves the query part to use, `undefined` when the server has no ticket
   * route (the caller then sends the token, as released clients do), or
   * `null` when this attempt must not open a socket: an auth failure (no
   * reconnect, like close code 4003) or a transient error (reconnect
   * scheduled).
   */
  private async _getTicketQuery(
    params: ConnectParams,
    ticketSource: WsTicketSource,
    clientId: string,
  ): Promise<string | null | undefined> {
    let ticket: string | null | undefined;
    try {
      ticket = await ticketSource.getWebSocketTicket?.(clientId);
    } catch (err) {
      if (this._currentParams !== params) {
        return null;
      }
      // Terminal, like close code 4003: retrying cannot succeed until the user
      // re-authenticates or updates the app (e.g. once a server enforces a
      // client version floor). HTTP sync surfaces the same error to the user.
      if (
        err instanceof AuthFailSPError ||
        err instanceof MissingCredentialsSPError ||
        err instanceof ClientUpdateRequiredSPError
      ) {
        SyncLog.warn(
          `SuperSyncWebSocketService: Ticket refused (${err.name}), not reconnecting.`,
        );
        return null;
      }
      SyncLog.warn('SuperSyncWebSocketService: Failed to get a WebSocket ticket', err);
      this._scheduleReconnect();
      return null;
    }
    if (ticket == null) {
      params.isTicketUnsupported = true;
      SyncLog.log(
        'SuperSyncWebSocketService: Server has no ticket route, using the token',
      );
      return undefined;
    }
    return `ticket=${encodeURIComponent(ticket)}`;
  }

  private _handleMessage(msg: WsMessage): void {
    switch (msg.type) {
      case 'new_ops':
        if (msg.latestSeq !== undefined) {
          this._newOpsNotification$.next({ latestSeq: msg.latestSeq });
        }
        break;
      case 'assistant_request':
        this._assistantRequest$.next();
        break;
      case 'ping':
        // Respond with app-level pong
        this._sendMessage({ type: 'pong' });
        break;
      case 'connected':
        SyncLog.log(`SuperSyncWebSocketService: Server confirmed connection`);
        break;
      case 'presence_state':
        if (typeof msg.payload === 'string' && typeof msg.ordinal === 'number') {
          this._presenceMessage$.next({
            kind: 'state',
            payload: msg.payload,
            ordinal: msg.ordinal,
            producerConnected: msg.producerConnected !== false,
          });
        }
        break;
      case 'presence_cmd':
        if (typeof msg.payload === 'string') {
          this._presenceMessage$.next({ kind: 'cmd', payload: msg.payload });
        }
        break;
    }
  }

  /**
   * Sends an ephemeral presence message to the server for relay to this
   * user's other devices. Fire-and-forget: silently dropped when the socket
   * is not open — callers check `isConnected` first to skip the encoding.
   */
  sendPresence(type: 'presence_state' | 'presence_cmd', payload: string): void {
    this._sendMessage({ type, payload });
  }

  private _sendMessage(msg: Record<string, unknown>): void {
    if (this._ws?.readyState === WebSocket.OPEN) {
      try {
        this._ws.send(JSON.stringify(msg));
      } catch (err) {
        SyncLog.warn('SuperSyncWebSocketService: Failed to send message', err);
      }
    }
  }

  private _scheduleReconnect(): void {
    if (this._isIntentionalClose || !this._currentParams) {
      return;
    }
    if (this._reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      SyncLog.warn(
        `SuperSyncWebSocketService: Max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) reached`,
      );
      return;
    }

    this._reconnectAttempts++;
    const baseDelay = Math.min(
      MIN_RECONNECT_DELAY_MS * Math.pow(2, this._reconnectAttempts - 1),
      MAX_RECONNECT_DELAY_MS,
    );
    // Add jitter to prevent thundering herd
    // Random value between -1 and 1 for jitter
    const randomFactor = Math.random() * 2 - 1; // eslint-disable-line no-mixed-operators
    const jitter = baseDelay * JITTER_FACTOR * randomFactor;
    const delay = Math.round(baseDelay + jitter);

    SyncLog.log(
      `SuperSyncWebSocketService: Reconnecting in ${delay}ms (attempt ${this._reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`,
    );

    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this._currentParams && !this._isIntentionalClose) {
        this._startConnect(this._currentParams).catch((err) => {
          SyncLog.warn('SuperSyncWebSocketService: Reconnect attempt failed', err);
          this._scheduleReconnect();
        });
      }
    }, delay);
  }

  private _clearReconnectTimer(): void {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  private _startHeartbeatTimer(): void {
    this._clearHeartbeatTimer();
    this._heartbeatTimer = setTimeout(() => {
      SyncLog.warn(
        'SuperSyncWebSocketService: No heartbeat received, closing connection',
      );
      if (this._ws) {
        try {
          this._ws.close(4000, 'Heartbeat timeout');
        } catch (err) {
          SyncLog.warn(
            'SuperSyncWebSocketService: Error closing on heartbeat timeout',
            err,
          );
        }
      }
    }, HEARTBEAT_TIMEOUT_MS);
  }

  private _resetHeartbeatTimer(): void {
    if (this._heartbeatTimer) {
      this._startHeartbeatTimer();
    }
  }

  private _clearHeartbeatTimer(): void {
    if (this._heartbeatTimer) {
      clearTimeout(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }
}

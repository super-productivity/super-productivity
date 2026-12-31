import { NOOP_SYNC_LOGGER, type SyncLogger } from '@sp/sync-core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import {
  AuthFailSPError,
  ClientUpdateRequiredSPError,
  InvalidDataSPError,
  MissingCredentialsSPError,
  NetworkUnavailableSPError,
  WebPageResponseSPError,
} from '../../src/errors';
import {
  isRetryableUploadError,
  type NativeHttpExecutor,
  type NativeHttpRequestConfig,
  type NativeHttpResponse,
} from '../../src/http';
import type { ProviderPlatformInfo } from '../../src/platform';
import type {
  OpUploadResponse,
  RestorePointsResponse,
  RestoreSnapshotResponse,
  SnapshotUploadResponse,
  SuperSyncOpDownloadResponse,
  SyncOperation,
} from '../../src/provider-types';
import {
  PROVIDER_ID_SUPER_SYNC,
  SUPER_SYNC_DEFAULT_BASE_URL,
  SuperSyncCaptureUnsupportedError,
  SuperSyncProvider,
  type SuperSyncDeps,
  type SuperSyncDeviceListResponse,
  type SuperSyncCaptureClaimResult,
  type SuperSyncCaptureGrantList,
  type SuperSyncCaptureTokenResult,
  type SuperSyncCaptureConnectCodeResult,
  type SuperSyncReplaceTokenResult,
  type SuperSyncPrivateCfg,
  type SuperSyncResponseValidators,
  type SuperSyncStorage,
} from '../../src/super-sync';
import type { SyncCredentialStorePort } from '../../src/credential-store';

// Helpers reused across native-platform decompression assertions.
const blobToUint8Array = async (blob: Blob): Promise<Uint8Array> => {
  const arrayBuffer = await blob.arrayBuffer();
  return new Uint8Array(arrayBuffer);
};

const decompressGzip = async (compressed: Uint8Array | Blob): Promise<string> => {
  const bytes =
    compressed instanceof Blob ? await blobToUint8Array(compressed) : compressed;
  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter();
  writer.write(bytes as BufferSource);
  writer.close();
  const decompressed = await new Response(stream.readable).arrayBuffer();
  return new TextDecoder().decode(decompressed);
};

const decompressBase64Gzip = async (base64: string): Promise<string> => {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return decompressGzip(bytes);
};

type CredentialStoreMock = {
  [K in keyof SyncCredentialStorePort<
    typeof PROVIDER_ID_SUPER_SYNC,
    SuperSyncPrivateCfg
  >]: ReturnType<typeof vi.fn>;
};

const createCredentialStoreMock = (): CredentialStoreMock & {
  __asPort: () => SyncCredentialStorePort<
    typeof PROVIDER_ID_SUPER_SYNC,
    SuperSyncPrivateCfg
  >;
} => {
  const mock = {
    load: vi.fn(),
    setComplete: vi.fn(),
    updatePartial: vi.fn(),
    upsertPartial: vi.fn(),
    clear: vi.fn(),
    onConfigChange: vi.fn(),
    invalidateInMemoryCache: vi.fn(),
  };
  return {
    ...mock,
    __asPort: () =>
      mock as unknown as SyncCredentialStorePort<
        typeof PROVIDER_ID_SUPER_SYNC,
        SuperSyncPrivateCfg
      >,
  };
};

const createStorageMock = (): {
  port: SuperSyncStorage;
  getLastServerSeq: ReturnType<typeof vi.fn>;
  setLastServerSeq: ReturnType<typeof vi.fn>;
  removeLastServerSeq: ReturnType<typeof vi.fn>;
} => {
  const getLastServerSeq = vi.fn().mockReturnValue(null);
  const setLastServerSeq = vi.fn();
  const removeLastServerSeq = vi.fn();
  let lastSyncedAccount: ReturnType<SuperSyncStorage['getLastSyncedAccount']> = null;
  return {
    port: {
      getLastServerSeq: (key: string) => getLastServerSeq(key) as number | null,
      setLastServerSeq: (key: string, value: number) =>
        setLastServerSeq(key, value) as void,
      removeLastServerSeq: (key: string) => removeLastServerSeq(key) as void,
      getLastSyncedAccount: () => lastSyncedAccount,
      setLastSyncedAccount: (value) => {
        lastSyncedAccount = value;
      },
    },
    getLastServerSeq,
    setLastServerSeq,
    removeLastServerSeq,
  };
};

const createValidatorsPassthrough = (): SuperSyncResponseValidators => ({
  validateOpUpload: (data) => data as OpUploadResponse,
  validateOpDownload: (data) => data as SuperSyncOpDownloadResponse,
  validateSnapshotUpload: (data) => data as SnapshotUploadResponse,
  validateRestorePoints: (data) => data as RestorePointsResponse,
  validateRestoreSnapshot: (data) => data as RestoreSnapshotResponse,
  validateDeleteAllData: (data) => data as { success: boolean },
  validateDevices: (data) => data as SuperSyncDeviceListResponse,
  validateReplaceToken: (data) => data as SuperSyncReplaceTokenResult,
  validateCaptureClaim: (data) => data as SuperSyncCaptureClaimResult,
  validateCaptureGrants: (data) => data as SuperSyncCaptureGrantList,
  validateCaptureConnectCode: (data) => data as SuperSyncCaptureConnectCodeResult,
  validateCaptureToken: (data) => data as SuperSyncCaptureTokenResult,
});

const createLoggerSpy = (): {
  logger: SyncLogger;
  spy: { [K in keyof SyncLogger]: MockInstance };
} => {
  const spy = {
    log: vi.spyOn(NOOP_SYNC_LOGGER, 'log'),
    error: vi.spyOn(NOOP_SYNC_LOGGER, 'error'),
    err: vi.spyOn(NOOP_SYNC_LOGGER, 'err'),
    normal: vi.spyOn(NOOP_SYNC_LOGGER, 'normal'),
    verbose: vi.spyOn(NOOP_SYNC_LOGGER, 'verbose'),
    info: vi.spyOn(NOOP_SYNC_LOGGER, 'info'),
    warn: vi.spyOn(NOOP_SYNC_LOGGER, 'warn'),
    critical: vi.spyOn(NOOP_SYNC_LOGGER, 'critical'),
    debug: vi.spyOn(NOOP_SYNC_LOGGER, 'debug'),
  };
  return { logger: NOOP_SYNC_LOGGER, spy };
};

interface BuildProviderResult {
  provider: SuperSyncProvider;
  deps: SuperSyncDeps;
  cfgStore: CredentialStoreMock;
  fetchMock: ReturnType<typeof vi.fn>;
  storage: ReturnType<typeof createStorageMock>;
  validators: SuperSyncResponseValidators;
  platformInfo: { -readonly [K in keyof ProviderPlatformInfo]: ProviderPlatformInfo[K] };
  nativeHttpExecutor: ReturnType<typeof vi.fn>;
  webRequestRetryDelay: ReturnType<typeof vi.fn>;
}

const buildProvider = (
  overrides?: Partial<{
    isNativePlatform: boolean;
    isAndroidWebView: boolean;
    isIosNative: boolean;
    validators: SuperSyncResponseValidators;
    appVersion: string;
  }>,
): BuildProviderResult => {
  const cfgStore = createCredentialStoreMock();
  const storage = createStorageMock();
  const validators = overrides?.validators ?? createValidatorsPassthrough();
  const fetchMock = vi.fn();
  const nativeHttpExecutor = vi.fn();
  const webRequestRetryDelay = vi.fn().mockResolvedValue(undefined);
  const platformInfo: BuildProviderResult['platformInfo'] = {
    isNativePlatform: overrides?.isNativePlatform ?? false,
    isAndroidWebView: overrides?.isAndroidWebView ?? false,
    isIosNative: overrides?.isIosNative ?? false,
  };
  const deps: SuperSyncDeps = {
    logger: NOOP_SYNC_LOGGER,
    platformInfo,
    webFetch: () => fetchMock as unknown as typeof fetch,
    nativeHttpExecutor: nativeHttpExecutor as unknown as NativeHttpExecutor,
    credentialStore: cfgStore.__asPort(),
    storage: storage.port,
    responseValidators: validators,
    defaultBaseUrl: SUPER_SYNC_DEFAULT_BASE_URL,
    webRequestRetryDelay: webRequestRetryDelay as (ms: number) => Promise<void>,
    appVersion: overrides?.appVersion,
  };
  const provider = new SuperSyncProvider(deps);
  return {
    provider,
    deps,
    cfgStore,
    fetchMock,
    storage,
    validators,
    platformInfo,
    nativeHttpExecutor,
    webRequestRetryDelay,
  };
};

const testConfig: SuperSyncPrivateCfg = {
  baseUrl: 'https://sync.example.com',
  accessToken: 'test-access-token',
};

const createMockOperation = (overrides: Partial<SyncOperation> = {}): SyncOperation => ({
  id: 'op-123',
  clientId: 'client-1',
  actionType: 'ADD_TASK',
  opType: 'CRT',
  entityType: 'TASK',
  entityId: 'task-1',
  payload: { title: 'Test Task' },
  vectorClock: { client1: 1 },
  timestamp: Date.now(),
  schemaVersion: 1,
  ...overrides,
});

const okResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: () => Promise.resolve(body),
  }) as unknown as Response;

const errorResponse = (
  status: number,
  statusText: string,
  bodyText: string | (() => Promise<string>),
): Response =>
  ({
    ok: false,
    status,
    statusText,
    text: typeof bodyText === 'function' ? bodyText : () => Promise.resolve(bodyText),
  }) as unknown as Response;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SuperSyncProvider', () => {
  describe('properties', () => {
    it('has correct id', () => {
      const { provider } = buildProvider();
      expect(provider.id).toBe(PROVIDER_ID_SUPER_SYNC);
    });

    it('does not support force upload', () => {
      const { provider } = buildProvider();
      expect(provider.isUploadForcePossible).toBe(false);
    });

    it('supports operation sync', () => {
      const { provider } = buildProvider();
      expect(provider.supportsOperationSync).toBe(true);
    });

    it('has max concurrent requests set to 10', () => {
      const { provider } = buildProvider();
      expect(provider.maxConcurrentRequests).toBe(10);
    });
  });

  describe('isReady', () => {
    it('returns true when accessToken is configured', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      expect(await provider.isReady()).toBe(true);
    });

    it('returns false when config is null', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue(null);
      expect(await provider.isReady()).toBe(false);
    });

    it('returns true when baseUrl is missing but accessToken is set', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        accessToken: 'token',
      } as SuperSyncPrivateCfg);
      expect(await provider.isReady()).toBe(true);
    });

    it('returns false when accessToken is missing', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        baseUrl: 'https://sync.example.com',
      } as SuperSyncPrivateCfg);
      expect(await provider.isReady()).toBe(false);
    });

    it('returns false when encryption is enabled but the key is missing (half-configured)', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        accessToken: 'token',
        isEncryptionEnabled: true,
        encryptKey: '',
      } as SuperSyncPrivateCfg);
      expect(await provider.isReady()).toBe(false);
    });

    it('returns true when encryption is enabled and the key is present', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        accessToken: 'token',
        isEncryptionEnabled: true,
        encryptKey: 'secret',
      } as SuperSyncPrivateCfg);
      expect(await provider.isReady()).toBe(true);
    });
  });

  describe('isEncryptionEnabled', () => {
    it('reflects the config flag even when no key is present (half-configured)', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        accessToken: 'token',
        isEncryptionEnabled: true,
        encryptKey: '',
      } as SuperSyncPrivateCfg);
      expect(await provider.isEncryptionEnabled()).toBe(true);
    });

    it('returns false when encryption is disabled', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        accessToken: 'token',
        isEncryptionEnabled: false,
      } as SuperSyncPrivateCfg);
      expect(await provider.isEncryptionEnabled()).toBe(false);
    });

    it('returns false when config is null', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue(null);
      expect(await provider.isEncryptionEnabled()).toBe(false);
    });
  });

  describe('setPrivateCfg', () => {
    it('forwards the config to credentialStore.setComplete', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.setComplete.mockResolvedValue(undefined);
      await provider.setPrivateCfg(testConfig);
      expect(cfgStore.setComplete).toHaveBeenCalledWith(testConfig);
    });

    it('invalidates cached server-seq key so subsequent calls load fresh config', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.setComplete.mockResolvedValue(undefined);
      fetchMock.mockResolvedValue(okResponse({ ops: [], hasMore: false, latestSeq: 0 }));

      cfgStore.load.mockResolvedValue({
        ...testConfig,
        baseUrl: 'https://server1.com',
      });
      await provider.downloadOps(0);

      await provider.setPrivateCfg({
        ...testConfig,
        baseUrl: 'https://server2.com',
      });

      cfgStore.load.mockResolvedValue({
        ...testConfig,
        baseUrl: 'https://server2.com',
      });
      await provider.downloadOps(0);

      const lastCallUrl = fetchMock.mock.calls.at(-1)?.[0];
      expect(String(lastCallUrl)).toContain('server2.com');
    });

    it('clears learned server capabilities when the config changes', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        okResponse({
          ops: [],
          hasMore: false,
          latestSeq: 0,
          capabilities: { causalRepairSnapshots: true },
        }),
      );

      await provider.downloadOps(0);
      expect(provider.supportsCausalRepairSnapshots()).toBe(true);

      await provider.setPrivateCfg(testConfig);

      expect(provider.supportsCausalRepairSnapshots()).toBe(false);
    });
  });

  describe('config loading', () => {
    it("calls credentialStore.load for each operation (caching is the store's responsibility)", async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ ops: [], hasMore: false, latestSeq: 0 }));

      await provider.downloadOps(0);
      await provider.downloadOps(1);
      await provider.downloadOps(2);

      expect(cfgStore.load).toHaveBeenCalledTimes(3);
    });

    it('caches the server-seq key (load called once across repeated getLastServerSeq)', async () => {
      const { provider, cfgStore, storage } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      storage.getLastServerSeq.mockReturnValue(10);

      await provider.getLastServerSeq();
      await provider.getLastServerSeq();
      await provider.getLastServerSeq();

      expect(cfgStore.load).toHaveBeenCalledTimes(1);
    });
  });

  describe('invalidateCredentialCache', () => {
    it('drops the cached seq key so a token rotated by another tab is picked up', async () => {
      const { provider, cfgStore, storage } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      storage.getLastServerSeq.mockReturnValue(10);
      await provider.getLastServerSeq();
      const oldKey = storage.getLastServerSeq.mock.calls[0][0] as string;

      // Another tab replaced the token on the shared store; the cached seq
      // key would keep reading the OLD token's (already removed) cursor slot.
      cfgStore.load.mockResolvedValue({ ...testConfig, accessToken: 'rotated-token' });
      provider.invalidateCredentialCache();
      await provider.getLastServerSeq();

      const newKey = storage.getLastServerSeq.mock.calls[1][0] as string;
      expect(newKey).not.toBe(oldKey);
    });

    it('drops the credential store in-memory cache', () => {
      const { provider, cfgStore } = buildProvider();

      provider.invalidateCredentialCache();

      expect(cfgStore.invalidateInMemoryCache).toHaveBeenCalled();
    });
  });

  describe('getWebSocketParams', () => {
    it('returns null when access token is missing', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        baseUrl: 'https://sync.example.com',
      } as SuperSyncPrivateCfg);
      expect(await provider.getWebSocketParams()).toBeNull();
    });

    it('returns sanitized params using the configured base URL', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        baseUrl: 'https://sync.example.com/',
        accessToken: 'token​123',
      } as SuperSyncPrivateCfg);

      expect(await provider.getWebSocketParams()).toEqual({
        baseUrl: 'https://sync.example.com',
        accessToken: 'token123',
      });
    });

    it('falls back to the default base URL when none is configured', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        accessToken: 'test-access-token',
      } as SuperSyncPrivateCfg);

      expect(await provider.getWebSocketParams()).toEqual({
        baseUrl: SUPER_SYNC_DEFAULT_BASE_URL,
        accessToken: 'test-access-token',
      });
    });
  });

  describe('getWebSocketTicket', () => {
    it('POSTs with the token in the header and returns the ticket', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ ticket: 'tkt.sig', expiresInMs: 30000 }));

      expect(await provider.getWebSocketTicket('client/1')).toBe('tkt.sig');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://sync.example.com/api/sync/ws-ticket?clientId=client%2F1');
      expect(url).not.toContain('test-access-token');
      expect(options.method).toBe('POST');
      expect(options.body).toBe('{}');
      expect((options.headers as Headers).get('Authorization')).toBe(
        'Bearer test-access-token',
      );
    });

    it('returns null on a server without tickets (404)', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(errorResponse(404, 'Not Found', ''));

      expect(await provider.getWebSocketTicket('client-1')).toBeNull();
    });

    it('throws AuthFailSPError on 401', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(401, 'Unauthorized', JSON.stringify({ error: 'Token expired' })),
      );

      await expect(provider.getWebSocketTicket('client-1')).rejects.toBeInstanceOf(
        AuthFailSPError,
      );
    });

    it('throws InvalidDataSPError when the response has no ticket', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({}));

      await expect(provider.getWebSocketTicket('client-1')).rejects.toBeInstanceOf(
        InvalidDataSPError,
      );
    });
  });

  describe('uploadOps', () => {
    it('uploads operations successfully', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const mockResponse = {
        results: [{ opId: 'op-123', accepted: true, serverSeq: 1 }],
        latestSeq: 1,
      };
      fetchMock.mockResolvedValue(okResponse(mockResponse));

      const ops = [createMockOperation()];
      const result = await provider.uploadOps(ops, 'client-1');

      expect(result).toEqual(mockResponse);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://sync.example.com/api/sync/ops');
      expect(options.method).toBe('POST');
      const headers = options.headers as Headers;
      expect(headers.get('Authorization')).toBe('Bearer test-access-token');
      expect(headers.get('Content-Type')).toBe('application/json');

      const bodyJson = await decompressGzip(options.body as Blob);
      const body = JSON.parse(bodyJson);
      expect(body.ops).toEqual(ops);
      expect(body.clientId).toBe('client-1');
      expect(body.requestId).toMatch(/^ops-v1-/);
      expect(body.requestId.length).toBeLessThanOrEqual(64);
    });

    it('uses a stable requestId across retries/key-reordering/encrypted IV changes', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ results: [], latestSeq: 5 }));

      const firstOp = createMockOperation({
        id: 'op-123',
        payload: { top: 'value', nested: { a: 1, b: 2 } },
        vectorClock: { client1: 1, client2: 2 },
      });
      const secondOp = createMockOperation({ id: 'op-456', entityId: 'task-2' });
      const ops = [firstOp, secondOp];

      // Call 0: original batch
      await provider.uploadOps(ops, 'client-1', 2);
      // Call 1: same batch, retried with different lastKnownServerSeq
      await provider.uploadOps(ops, 'client-1', 4);
      // Call 2: same batch with nested keys reordered (stable JSON)
      await provider.uploadOps(
        [
          {
            ...firstOp,
            payload: { nested: { b: 2, a: 1 }, top: 'value' },
            vectorClock: { client2: 2, client1: 1 },
          },
          secondOp,
        ],
        'client-1',
        4,
      );
      // Call 3: same batch but first op's payload content changed
      await provider.uploadOps(
        [{ ...firstOp, payload: { title: 'Changed Task' } }, secondOp],
        'client-1',
        4,
      );
      // Call 4: extended batch (extra op appended)
      await provider.uploadOps(
        [...ops, createMockOperation({ id: 'op-789', entityId: 'task-3' })],
        'client-1',
        4,
      );
      const encryptedOp = createMockOperation({
        id: 'op-encrypted',
        payload: 'ciphertext-with-random-iv-a',
        isPayloadEncrypted: true,
      });
      // Call 5: encrypted payload
      await provider.uploadOps([encryptedOp], 'client-1', 4);
      // Call 6: same logical encrypted op after re-encryption with a fresh IV
      await provider.uploadOps(
        [{ ...encryptedOp, payload: 'ciphertext-with-random-iv-b' }],
        'client-1',
        4,
      );

      const bodies = await Promise.all(
        [0, 1, 2, 3, 4, 5, 6].map(async (i) => {
          const [, options] = fetchMock.mock.calls[i] as [string, RequestInit];
          return JSON.parse(await decompressGzip(options.body as Blob));
        }),
      );

      expect(bodies[1].requestId).toBe(bodies[0].requestId);
      expect(bodies[2].requestId).toBe(bodies[0].requestId);
      expect(bodies[3].requestId).not.toBe(bodies[0].requestId);
      expect(bodies[4].requestId).not.toBe(bodies[0].requestId);
      expect(bodies[6].requestId).toBe(bodies[5].requestId);
      expect(bodies[0].requestId.length).toBeLessThanOrEqual(64);
    });

    it('includes lastKnownServerSeq when provided', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        okResponse({
          results: [],
          latestSeq: 5,
          newOps: [{ serverSeq: 3, op: createMockOperation(), receivedAt: Date.now() }],
        }),
      );

      await provider.uploadOps([createMockOperation()], 'client-1', 2);

      const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(await decompressGzip(options.body as Blob));
      expect(body.lastKnownServerSeq).toBe(2);
    });

    it('throws MissingCredentialsSPError when config is missing', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue(null);
      await expect(
        provider.uploadOps([createMockOperation()], 'client-1'),
      ).rejects.toBeInstanceOf(MissingCredentialsSPError);
    });

    it('throws on API failure (web path uses HTTP <status> <statusText> form)', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(500, 'Internal Server Error', 'Server error'),
      );

      await expect(
        provider.uploadOps([createMockOperation()], 'client-1'),
      ).rejects.toThrow(/HTTP 500 Internal Server Error/);
    });

    it('strips trailing slash from baseUrl', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue({
        ...testConfig,
        baseUrl: 'https://sync.example.com/',
      });
      fetchMock.mockResolvedValue(okResponse({ results: [], latestSeq: 0 }));

      await provider.uploadOps([createMockOperation()], 'client-1');

      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).toBe('https://sync.example.com/api/sync/ops');
    });
  });

  describe('downloadOps', () => {
    it('learns causal repair support from the download response', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        okResponse({
          ops: [],
          hasMore: false,
          latestSeq: 0,
          capabilities: { causalRepairSnapshots: true },
        }),
      );

      expect(provider.supportsCausalRepairSnapshots()).toBe(false);
      await provider.downloadOps(0);

      expect(provider.supportsCausalRepairSnapshots()).toBe(true);
    });

    it('reports the app version as a query parameter when the host supplies one (#9962)', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider({ appVersion: '18.22.0' });
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ ops: [], hasMore: false, latestSeq: 0 }));

      await provider.downloadOps(0, 'client-1');

      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).toBe(
        'https://sync.example.com/api/sync/ops?sinceSeq=0&excludeClient=client-1&appVersion=18.22.0',
      );
    });

    it('sends no appVersion parameter when the host supplies none', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ ops: [], hasMore: false, latestSeq: 0 }));

      await provider.downloadOps(0, 'client-1');

      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).not.toContain('appVersion');
    });

    it('downloads operations successfully', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const mockResponse = {
        ops: [{ serverSeq: 1, op: createMockOperation(), receivedAt: Date.now() }],
        hasMore: false,
        latestSeq: 1,
      };
      fetchMock.mockResolvedValue(okResponse(mockResponse));

      const result = await provider.downloadOps(0);

      expect(result).toEqual(mockResponse);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).toBe('https://sync.example.com/api/sync/ops?sinceSeq=0');
    });

    it('includes excludeClient parameter when provided', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ ops: [], hasMore: false, latestSeq: 0 }));

      await provider.downloadOps(0, 'client-1');

      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).toContain('excludeClient=client-1');
    });

    it('includes limit parameter when provided', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ ops: [], hasMore: false, latestSeq: 0 }));

      await provider.downloadOps(0, undefined, 100);

      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).toContain('limit=100');
    });

    it('includes all query parameters when provided', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ ops: [], hasMore: false, latestSeq: 0 }));

      await provider.downloadOps(5, 'client-1', 50);

      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).toContain('sinceSeq=5');
      expect(url).toContain('excludeClient=client-1');
      expect(url).toContain('limit=50');
    });

    it('throws MissingCredentialsSPError when config is missing', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue(null);
      await expect(provider.downloadOps(0)).rejects.toBeInstanceOf(
        MissingCredentialsSPError,
      );
    });
  });

  describe('getDevices', () => {
    it('fetches the device list from the account-scoped endpoint', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const mockResponse = {
        devices: [{ clientId: 'E_abc123', lastSeenAt: 1700000000000 }],
      };
      fetchMock.mockResolvedValue(okResponse(mockResponse));

      const result = await provider.getDevices();

      expect(result).toEqual(mockResponse);
      const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://sync.example.com/api/sync/devices');
      // Read-only by design: the server offers no per-device revocation.
      expect(options.method).toBe('GET');
    });
  });

  describe('agent task capture', () => {
    const call = (
      fetchMock: ReturnType<typeof vi.fn>,
      index = 0,
    ): { url: string; method?: string; body?: unknown } => {
      const [url, options] = fetchMock.mock.calls[index] as [string, RequestInit];
      return {
        url,
        method: options.method,
        body: options.body ? JSON.parse(options.body as string) : undefined,
      };
    };

    it('registers the key and reports a switched-off account as disabled', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock
        .mockResolvedValueOnce(okResponse({ status: 'unchanged', discarded: 0 }))
        .mockResolvedValueOnce(
          errorResponse(409, 'Conflict', JSON.stringify({ error: 'capture_disabled' })),
        );

      expect(await provider.registerCaptureKey('spki')).toBe('unchanged');
      expect(await provider.registerCaptureKey('spki')).toBe('disabled');
      expect(call(fetchMock)).toEqual({
        url: 'https://sync.example.com/api/capture/key',
        method: 'PUT',
        body: { publicKey: 'spki' },
      });
    });

    it('claims and acks with the device id', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const claim = { status: 'ok', items: [] };
      fetchMock
        .mockResolvedValueOnce(okResponse(claim))
        .mockResolvedValueOnce(okResponse({ deleted: 1 }));

      expect(await provider.claimCaptures('dev-1', 'fp')).toEqual(claim);
      await provider.ackCaptures('dev-1', [{ itemId: 'i', taskId: 't' }]);
      expect(call(fetchMock, 0)).toEqual({
        url: 'https://sync.example.com/api/capture/claim',
        method: 'POST',
        body: { deviceId: 'dev-1', fingerprint: 'fp' },
      });
      expect(call(fetchMock, 1).body).toEqual({
        deviceId: 'dev-1',
        acks: [{ itemId: 'i', taskId: 't' }],
      });
    });

    it('does not replace a connection code by retrying a lost response', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
      await expect(provider.createCaptureConnectCode()).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(call(fetchMock).url).toBe(
        'https://sync.example.com/api/capture/connect-code',
      );
      expect(call(fetchMock).body).toEqual({});
    });

    it('reports connection-code support missing on an older server', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(errorResponse(404, 'Not Found', ''));
      await expect(provider.createCaptureConnectCode()).rejects.toBeInstanceOf(
        SuperSyncCaptureUnsupportedError,
      );
    });

    it('creates a token without retrying a lost response', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

      await expect(provider.createCaptureToken('Claude')).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(call(fetchMock).body).toEqual({ clientName: 'Claude' });
    });

    it('revokes with discard and treats an unknown grant as revoked', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValueOnce(
        errorResponse(404, 'Not Found', JSON.stringify({ error: 'Not found' })),
      );

      await provider.revokeCaptureGrant('g/1', true);
      expect(call(fetchMock)).toMatchObject({
        url: 'https://sync.example.com/api/capture/grants/g%2F1?discard=1',
        method: 'DELETE',
      });
    });

    it('lets capture be switched off on a server without capture (404)', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(errorResponse(404, 'Not Found', ''));

      expect(await provider.listCaptureGrants()).toEqual({ grants: [] });
      expect(await provider.claimCaptures('dev-1', 'fp')).toEqual({
        status: 'unsupported',
      });
      await expect(provider.registerCaptureKey('pub')).rejects.toBeInstanceOf(
        SuperSyncCaptureUnsupportedError,
      );
      await expect(provider.createCaptureToken('Claude')).rejects.toBeInstanceOf(
        SuperSyncCaptureUnsupportedError,
      );
      await provider.disableCaptureKey();
      expect(call(fetchMock, 4)).toMatchObject({
        url: 'https://sync.example.com/api/capture/key',
        method: 'DELETE',
      });
    });

    it('builds the MCP URL from the configured server, without a trailing slash', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({ ...testConfig, baseUrl: 'https://own.example/' });

      expect(await provider.getCaptureMcpUrl()).toBe('https://own.example/mcp');
    });
  });

  describe('signOutAllOtherDevices', () => {
    const replaceTokenResponse = { token: 'fresh-token' };

    it('posts to /api/replace-token and stores the fresh token', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      cfgStore.setComplete.mockResolvedValue(undefined);
      fetchMock.mockResolvedValue(okResponse(replaceTokenResponse));

      await provider.signOutAllOtherDevices();

      const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://sync.example.com/api/replace-token');
      expect(options.method).toBe('POST');
      // Fastify rejects a body-less POST with a JSON content type
      // (FST_ERR_CTP_EMPTY_JSON_BODY) — an explicit body must be sent.
      expect(options.body).toBe('{}');
      expect(cfgStore.setComplete).toHaveBeenCalledWith({
        ...testConfig,
        accessToken: 'fresh-token',
      });
    });

    it('sends the JSON body through the native HTTP path too', async () => {
      const { provider, cfgStore, nativeHttpExecutor } = buildProvider({
        isNativePlatform: true,
      });
      cfgStore.load.mockResolvedValue(testConfig);
      cfgStore.setComplete.mockResolvedValue(undefined);
      nativeHttpExecutor.mockResolvedValue({
        status: 200,
        data: replaceTokenResponse,
      });

      await provider.signOutAllOtherDevices();

      const requestCfg = nativeHttpExecutor.mock.calls[0][0] as NativeHttpRequestConfig;
      expect(requestCfg.url).toBe('https://sync.example.com/api/replace-token');
      expect(requestCfg.method).toBe('POST');
      expect(requestCfg.data).toBe('{}');
    });

    it('carries the lastServerSeq cursor over to the new token key', async () => {
      const { provider, cfgStore, fetchMock, storage } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      // Mirror the real store: after setComplete, load returns the new config,
      // so the seq key is recomputed from the fresh token.
      cfgStore.setComplete.mockImplementation(async (cfg: SuperSyncPrivateCfg) => {
        cfgStore.load.mockResolvedValue(cfg);
      });
      storage.getLastServerSeq.mockReturnValue(42);
      fetchMock.mockResolvedValue(okResponse(replaceTokenResponse));

      await provider.signOutAllOtherDevices();

      const oldKey = storage.getLastServerSeq.mock.calls[0][0] as string;
      const [newKey, seq] = storage.setLastServerSeq.mock.calls[0] as [string, number];
      expect(seq).toBe(42);
      // Same account, same op stream — but the key hashes the token, so without
      // the carry-over the swap would reset the cursor and force a full re-download.
      expect(newKey).not.toBe(oldKey);
      // Crash-safety ordering: the cursor lands under the NEW token's key
      // BEFORE the token is persisted — a hard kill in between leaves an
      // orphaned entry, never a persisted token without its cursor.
      expect(storage.setLastServerSeq.mock.invocationCallOrder[0]).toBeLessThan(
        cfgStore.setComplete.mock.invocationCallOrder[0],
      );
      // The old token's entry is cleaned up, and only after the new one exists.
      expect(storage.removeLastServerSeq).toHaveBeenCalledWith(oldKey);
      expect(storage.removeLastServerSeq.mock.invocationCallOrder[0]).toBeGreaterThan(
        storage.setLastServerSeq.mock.invocationCallOrder[0],
      );
    });

    it('does not delete the cursor when old and new seq keys coincide', async () => {
      const { provider, cfgStore, fetchMock, storage } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      cfgStore.setComplete.mockResolvedValue(undefined);
      storage.getLastServerSeq.mockReturnValue(42);
      // Degenerate server response: the "fresh" token equals the old one, so
      // both keys hash identically — removal would wipe the cursor just written.
      fetchMock.mockResolvedValue(okResponse({ token: testConfig.accessToken }));

      await provider.signOutAllOtherDevices();

      expect(storage.setLastServerSeq).toHaveBeenCalledWith(expect.any(String), 42);
      expect(storage.removeLastServerSeq).not.toHaveBeenCalled();
    });

    it('does not retry a transient failure — replace-token is not idempotent', async () => {
      const { provider, cfgStore, fetchMock, webRequestRetryDelay } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      // If the bump landed server-side but the response was lost, a retry
      // would re-POST with the already-revoked token and 401.
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

      await expect(provider.signOutAllOtherDevices()).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(webRequestRetryDelay).not.toHaveBeenCalled();
      expect(cfgStore.setComplete).not.toHaveBeenCalled();
    });

    it('keeps the stored config untouched when the response is invalid', async () => {
      const validators = createValidatorsPassthrough();
      validators.validateReplaceToken = () => {
        throw new Error('invalid response');
      };
      const { provider, cfgStore, fetchMock } = buildProvider({ validators });
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ nope: true }));

      await expect(provider.signOutAllOtherDevices()).rejects.toThrow('invalid response');
      expect(cfgStore.setComplete).not.toHaveBeenCalled();
    });
  });

  describe('getLastServerSeq', () => {
    it('returns 0 when no value is stored', async () => {
      const { provider, cfgStore, storage } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      storage.getLastServerSeq.mockReturnValue(null);

      expect(await provider.getLastServerSeq()).toBe(0);
    });

    it('returns stored value when present', async () => {
      const { provider, cfgStore, storage } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      storage.getLastServerSeq.mockReturnValue(42);

      expect(await provider.getLastServerSeq()).toBe(42);
    });

    it('uses unique key per server URL', async () => {
      const { provider, cfgStore, storage } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      storage.getLastServerSeq.mockReturnValue(10);

      await provider.getLastServerSeq();

      expect(storage.getLastServerSeq).toHaveBeenCalledWith(
        expect.stringMatching(/^super_sync_last_server_seq_/),
      );
    });
  });

  describe('setLastServerSeq', () => {
    it('stores the sequence value', async () => {
      const { provider, cfgStore, storage } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);

      await provider.setLastServerSeq(100);

      expect(storage.setLastServerSeq).toHaveBeenCalledWith(
        expect.stringMatching(/^super_sync_last_server_seq_/),
        100,
      );
    });
  });

  describe('error handling', () => {
    it('retries transient web fetch failures before succeeding', async () => {
      const { provider, cfgStore, fetchMock, webRequestRetryDelay } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(okResponse({ ops: [], hasMore: false, latestSeq: 7 }));

      const result = await provider.downloadOps(0, 'client-1');

      expect(result.latestSeq).toBe(7);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(webRequestRetryDelay).toHaveBeenCalledWith(1000);
    });

    it('uses linear 1s/2s backoff across two web retries', async () => {
      const { provider, cfgStore, fetchMock, webRequestRetryDelay } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(okResponse({ ops: [], hasMore: false, latestSeq: 9 }));

      const result = await provider.downloadOps(0, 'client-1');

      expect(result.latestSeq).toBe(9);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(webRequestRetryDelay.mock.calls).toEqual([[1000], [2000]]);
    });

    it('throws NetworkUnavailableSPError after web retries are exhausted', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

      let caught: unknown;
      try {
        await provider.downloadOps(0, 'client-1');
      } catch (e) {
        caught = e;
      }

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(caught).toBeInstanceOf(NetworkUnavailableSPError);
      expect((caught as Error).message).toBe(
        'Unable to connect to SuperSync server. Check your internet connection.',
      );
      // Provider's existing retry contract (regex used by op-log uploader)
      // must keep matching this error string after the type refactor.
      expect(isRetryableUploadError(caught as Error)).toBe(true);
      // Privacy invariant: surface must not leak path/clientId.
      expect((caught as Error).message).not.toContain('/api/sync/ops');
      expect((caught as Error).message).not.toContain('client-1');
    });

    it('does NOT retry AbortError (fetch timeout) — surfaces timeout error', async () => {
      const { provider, cfgStore, fetchMock, webRequestRetryDelay } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const abortErr = new Error('aborted');
      abortErr.name = 'AbortError';
      fetchMock.mockRejectedValue(abortErr);

      let caught: Error | undefined;
      try {
        await provider.downloadOps(0, 'client-1');
      } catch (e) {
        caught = e as Error;
      }

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(webRequestRetryDelay).not.toHaveBeenCalled();
      expect(caught?.message).toMatch(/^SuperSync request timeout/);
    });

    it('does NOT retry HTTP-status responses (e.g. 5xx) at the web layer', async () => {
      const { provider, cfgStore, fetchMock, webRequestRetryDelay } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(errorResponse(500, 'Internal Server Error', ''));

      await expect(provider.downloadOps(0, 'client-1')).rejects.toThrow(/^HTTP 500/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(webRequestRetryDelay).not.toHaveBeenCalled();
    });

    it('does NOT retry auth failures', async () => {
      const { provider, cfgStore, fetchMock, webRequestRetryDelay } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(401, 'Unauthorized', JSON.stringify({ error: 'Token expired' })),
      );

      await expect(provider.downloadOps(0, 'client-1')).rejects.toBeInstanceOf(
        AuthFailSPError,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(webRequestRetryDelay).not.toHaveBeenCalled();
    });

    it('threads extracted reason into thrown HTTP error for non-auth 5xx', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(
          500,
          'Internal Server Error',
          '{"error":"database connection failed"}',
        ),
      );

      await expect(provider.downloadOps(0)).rejects.toThrow(
        'HTTP 500 Internal Server Error — database connection failed',
      );
    });

    it('handles text() failure gracefully (no reason, status only)', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(500, 'Internal Server Error', () =>
          Promise.reject(new Error('Cannot read body')),
        ),
      );

      await expect(provider.downloadOps(0)).rejects.toThrow(
        'HTTP 500 Internal Server Error',
      );
    });

    it('throws on 429 Rate Limited', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(
          429,
          'Too Many Requests',
          JSON.stringify({
            statusCode: 429,
            code: 'FST_TOO_MANY_REQUESTS',
            error: 'Too Many Requests',
            message: 'Rate limit exceeded, retry in 5 minutes',
          }),
        ),
      );

      await expect(
        provider.uploadOps([createMockOperation()], 'client-1'),
      ).rejects.toThrow(
        /HTTP 429 Too Many Requests — Too Many Requests — retry in 5 minutes/,
      );
    });

    it('throws on 413 Storage Quota Exceeded', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(
          413,
          'Payload Too Large',
          '{"error":"Storage quota exceeded","errorCode":"STORAGE_QUOTA_EXCEEDED"}',
        ),
      );

      await expect(
        provider.uploadSnapshot(
          {},
          'client-1',
          'recovery',
          {},
          1,
          undefined,
          'test-op-id',
        ),
      ).rejects.toThrow(/HTTP 413.*Storage quota exceeded/);
    });

    it('preserves structured errorCode on web non-2xx responses', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(
          409,
          'Conflict',
          '{"error":"SYNC_IMPORT_EXISTS","errorCode":"SYNC_IMPORT_EXISTS"}',
        ),
      );

      await expect(
        provider.uploadSnapshot(
          {},
          'client-1',
          'initial',
          {},
          1,
          undefined,
          'test-op-id',
        ),
      ).rejects.toMatchObject({
        code: 'SYNC_IMPORT_EXISTS',
        status: 409,
      });
    });

    it('preserves structured PAYLOAD_TOO_LARGE errorCode on web upload rejection', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(
          413,
          'Payload Too Large',
          '{"error":"Too many operations in upload batch.","errorCode":"PAYLOAD_TOO_LARGE"}',
        ),
      );

      await expect(
        provider.uploadOps([createMockOperation()], 'client-1'),
      ).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        status: 413,
      });
    });

    it('truncates server reason to 80 chars', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const longReason = 'x'.repeat(200);
      fetchMock.mockResolvedValue(
        errorResponse(500, 'ISE', JSON.stringify({ error: longReason })),
      );

      let captured: Error | undefined;
      try {
        await provider.downloadOps(0);
      } catch (e) {
        captured = e as Error;
      }
      expect(captured?.message).toBeDefined();
      // 80-char cap of the reason
      expect(captured!.message).toContain('x'.repeat(80));
      expect(captured!.message).not.toContain('x'.repeat(81));
    });
  });

  describe('authentication error handling', () => {
    it('throws AuthFailSPError on 401', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(
          401,
          'Unauthorized',
          JSON.stringify({ error: 'Invalid or expired token' }),
        ),
      );

      await expect(provider.downloadOps(0)).rejects.toBeInstanceOf(AuthFailSPError);
    });

    it('throws AuthFailSPError on 403', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(403, 'Forbidden', JSON.stringify({ error: 'Account deleted' })),
      );

      await expect(provider.downloadOps(0)).rejects.toBeInstanceOf(AuthFailSPError);
    });

    it('AuthFailSPError does NOT retain response body on `additionalLog` (privacy invariant)', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const sensitiveBody =
        '{"error":"Token expired","taskId":"abc","title":"secret task title","accessToken":"leak"}';
      fetchMock.mockResolvedValue(errorResponse(401, 'Unauthorized', sensitiveBody));

      let caught: AuthFailSPError | undefined;
      try {
        await provider.downloadOps(0);
      } catch (e) {
        caught = e as AuthFailSPError;
      }
      expect(caught).toBeInstanceOf(AuthFailSPError);
      // `additionalLog` carries the constructor args. SuperSync constructs
      // the error with ONE arg (a fixed status-form message) — the response
      // body is never passed. So no user content can land in `additionalLog`.
      const additionalLog = (caught as unknown as { additionalLog?: unknown[] })
        .additionalLog;
      const serializedAdditional = JSON.stringify(additionalLog);
      expect(serializedAdditional).not.toContain('secret task title');
      expect(serializedAdditional).not.toContain('"taskId"');
      expect(serializedAdditional).not.toContain('"accessToken"');
      expect(serializedAdditional).not.toContain('leak');
      // Same invariant on `.message`.
      expect(caught!.message).not.toContain('secret task title');
      expect(caught!.message).not.toContain('leak');
    });

    it('throws AuthFailSPError for uploadOps on 401', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(
          401,
          'Unauthorized',
          JSON.stringify({ error: 'Account not found' }),
        ),
      );

      await expect(
        provider.uploadOps([createMockOperation()], 'client-1'),
      ).rejects.toBeInstanceOf(AuthFailSPError);
    });

    it('throws AuthFailSPError for uploadSnapshot on 401', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(401, 'Unauthorized', JSON.stringify({ error: 'Invalid token' })),
      );

      await expect(
        provider.uploadSnapshot(
          {},
          'client-1',
          'recovery',
          {},
          1,
          undefined,
          'test-op-id',
        ),
      ).rejects.toBeInstanceOf(AuthFailSPError);
    });

    it("shows the server's reason in the AuthFailSPError message", async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(401, 'Unauthorized', JSON.stringify({ error: 'Token expired' })),
      );

      await expect(provider.downloadOps(0)).rejects.toThrow('Token expired');
    });
  });

  // A proxy or firewall that answers for the server says nothing about the
  // sign-in; counted as a refusal, three of them sign the device out.
  describe("answers that are not the server's (#12732)", () => {
    const BLOCK_PAGE = '<html><body>Access blocked: secret task title</body></html>';

    it.each([
      ['a web page', 403, BLOCK_PAGE],
      ['a web page', 401, BLOCK_PAGE],
      ['plain text', 401, 'Unauthorized'],
      ['an empty body', 403, ''],
      ['JSON without the error field', 403, '{"message":"Forbidden"}'],
      ['JSON null', 403, 'null'],
    ])('reads %s with status %i as no answer (web)', async (_, status, body) => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(errorResponse(status, '', body));

      const error = await provider.downloadOps(0).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(WebPageResponseSPError);
      expect((error as Error).message).not.toContain('secret task title');
      expect(isRetryableUploadError(error as Error)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('reads a web page with status 200 as no answer (web)', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(new Response(BLOCK_PAGE, { status: 200 }));

      await expect(provider.downloadOps(0)).rejects.toBeInstanceOf(
        WebPageResponseSPError,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('keeps a connection lost while reading the body a network error', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.reject(new TypeError('network error')),
      } as unknown as Response);

      await expect(provider.downloadOps(0)).rejects.toBeInstanceOf(
        NetworkUnavailableSPError,
      );
    });

    it.each([200, 401, 403])(
      'reads a web page with status %i as no answer (native)',
      async (status) => {
        const ctx = buildProvider({ isNativePlatform: true });
        ctx.cfgStore.load.mockResolvedValue(testConfig);
        ctx.nativeHttpExecutor.mockResolvedValue({
          status,
          headers: {},
          data: BLOCK_PAGE,
        });

        await expect(ctx.provider.downloadOps(0)).rejects.toBeInstanceOf(
          WebPageResponseSPError,
        );
      },
    );
  });

  describe('client update required (minimum app version)', () => {
    const updateRequiredBody = JSON.stringify({
      error: 'client_update_required',
      errorCode: 'CLIENT_UPDATE_REQUIRED',
    });

    it('throws ClientUpdateRequiredSPError on a download refusal, without retrying', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(426, 'Upgrade Required', updateRequiredBody),
      );

      await expect(provider.downloadOps(0)).rejects.toBeInstanceOf(
        ClientUpdateRequiredSPError,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('never treats the refusal as an auth failure, even with a 403 status', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(errorResponse(403, 'Forbidden', updateRequiredBody));

      const error = await provider.downloadOps(0).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ClientUpdateRequiredSPError);
      expect(error).not.toBeInstanceOf(AuthFailSPError);
    });

    it('keeps a fixed message that no retry or network classifier matches', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(
          503,
          'Service Unavailable',
          JSON.stringify({
            error: 'secret task title',
            errorCode: 'CLIENT_UPDATE_REQUIRED',
          }),
        ),
      );

      const error = (await provider
        .uploadOps([createMockOperation()], 'client-1')
        .catch((e: unknown) => e)) as Error;

      expect(error).toBeInstanceOf(ClientUpdateRequiredSPError);
      expect(error.message).not.toContain('secret task title');
      expect(isRetryableUploadError(error)).toBe(false);
    });

    it('throws ClientUpdateRequiredSPError on the native path', async () => {
      const ctx = buildProvider({ isNativePlatform: true });
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      ctx.nativeHttpExecutor.mockResolvedValue({
        status: 426,
        headers: {},
        data: { error: 'client_update_required', errorCode: 'CLIENT_UPDATE_REQUIRED' },
      });

      await expect(
        ctx.provider.uploadOps([createMockOperation()], 'client-1'),
      ).rejects.toBeInstanceOf(ClientUpdateRequiredSPError);
    });

    it('sends the app version on uploads and resets, not only on downloads', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider({ appVersion: '19.2.0' });
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValueOnce(okResponse({ results: [], latestSeq: 0 }));
      fetchMock.mockResolvedValueOnce(okResponse({ success: true }));

      await provider.uploadOps([createMockOperation()], 'client-1');
      await provider.deleteAllData();

      const urls = fetchMock.mock.calls.map(([url]) => url as string);
      expect(urls).toEqual([
        'https://sync.example.com/api/sync/ops?appVersion=19.2.0',
        'https://sync.example.com/api/sync/data?appVersion=19.2.0',
      ]);
    });

    it('sends the app version on the native path', async () => {
      const ctx = buildProvider({ isNativePlatform: true, appVersion: '19.2.0' });
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      ctx.nativeHttpExecutor.mockResolvedValue({
        status: 200,
        headers: {},
        data: { results: [], latestSeq: 0 },
      });

      await ctx.provider.uploadOps([createMockOperation()], 'client-1');

      const [request] = ctx.nativeHttpExecutor.mock.calls[0] as [NativeHttpRequestConfig];
      expect(request.url).toBe('https://sync.example.com/api/sync/ops?appVersion=19.2.0');
    });
  });

  describe('upload response with rejected ops', () => {
    it('returns response with CONFLICT_CONCURRENT rejection', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const mockResponse = {
        results: [
          {
            opId: 'op-123',
            accepted: false,
            error: 'Concurrent modification detected for TASK:task-1',
            errorCode: 'CONFLICT_CONCURRENT',
          },
        ],
        latestSeq: 5,
        newOps: [{ serverSeq: 3, op: createMockOperation(), receivedAt: Date.now() }],
      };
      fetchMock.mockResolvedValue(okResponse(mockResponse));

      const result = await provider.uploadOps([createMockOperation()], 'client-1', 2);

      expect(result.results.length).toBe(1);
      expect(result.results[0].accepted).toBe(false);
      expect(result.results[0].errorCode).toBe('CONFLICT_CONCURRENT');
      expect(result.results[0].error).toContain('Concurrent modification');
      expect(result.newOps).toBeDefined();
      expect(result.newOps!.length).toBe(1);
    });

    it('returns response with CONFLICT_SUPERSEDED rejection', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        okResponse({
          results: [
            {
              opId: 'op-123',
              accepted: false,
              error: 'Superseded',
              errorCode: 'CONFLICT_SUPERSEDED',
            },
          ],
          latestSeq: 5,
        }),
      );

      const result = await provider.uploadOps([createMockOperation()], 'client-1');
      expect(result.results[0].accepted).toBe(false);
      expect(result.results[0].errorCode).toBe('CONFLICT_SUPERSEDED');
    });

    it('returns response with DUPLICATE_OPERATION rejection', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        okResponse({
          results: [
            {
              opId: 'op-123',
              accepted: false,
              error: 'Duplicate operation ID',
              errorCode: 'DUPLICATE_OPERATION',
            },
          ],
          latestSeq: 5,
        }),
      );

      const result = await provider.uploadOps([createMockOperation()], 'client-1');
      expect(result.results[0].accepted).toBe(false);
      expect(result.results[0].errorCode).toBe('DUPLICATE_OPERATION');
    });

    it('returns mixed accept/reject results correctly', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        okResponse({
          results: [
            { opId: 'op-1', accepted: true, serverSeq: 10 },
            {
              opId: 'op-2',
              accepted: false,
              error: 'Concurrent modification',
              errorCode: 'CONFLICT_CONCURRENT',
            },
            { opId: 'op-3', accepted: true, serverSeq: 11 },
          ],
          latestSeq: 11,
        }),
      );

      const ops = [
        createMockOperation({ id: 'op-1' }),
        createMockOperation({ id: 'op-2' }),
        createMockOperation({ id: 'op-3' }),
      ];
      const result = await provider.uploadOps(ops, 'client-1');

      expect(result.results.length).toBe(3);
      expect(result.results[0].accepted).toBe(true);
      expect(result.results[1].accepted).toBe(false);
      expect(result.results[1].errorCode).toBe('CONFLICT_CONCURRENT');
      expect(result.results[2].accepted).toBe(true);
    });

    it('includes piggybacked ops even when upload has rejections', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const piggybackedOp = {
        serverSeq: 5,
        op: createMockOperation({ id: 'remote-op', entityId: 'task-2' }),
        receivedAt: Date.now(),
      };
      fetchMock.mockResolvedValue(
        okResponse({
          results: [
            {
              opId: 'op-123',
              accepted: false,
              error: 'Concurrent modification',
              errorCode: 'CONFLICT_CONCURRENT',
            },
          ],
          latestSeq: 10,
          newOps: [piggybackedOp],
          hasMorePiggyback: true,
        }),
      );

      const result = await provider.uploadOps([createMockOperation()], 'client-1', 4);

      expect(result.results[0].accepted).toBe(false);
      expect(result.newOps).toBeDefined();
      expect(result.newOps!.length).toBe(1);
      expect(result.newOps![0].op.id).toBe('remote-op');
      expect(result.hasMorePiggyback).toBe(true);
    });
  });

  describe('server URL key generation', () => {
    it('generates different keys for different URLs', async () => {
      const capturedKeys: string[] = [];

      const a = buildProvider();
      a.storage.getLastServerSeq.mockImplementation((key: string) => {
        capturedKeys.push(key);
        return null;
      });
      a.cfgStore.load.mockResolvedValue({
        ...testConfig,
        baseUrl: 'https://server1.com',
      });
      await a.provider.getLastServerSeq();

      const b = buildProvider();
      b.storage.getLastServerSeq.mockImplementation((key: string) => {
        capturedKeys.push(key);
        return null;
      });
      b.cfgStore.load.mockResolvedValue({
        ...testConfig,
        baseUrl: 'https://server2.com',
      });
      await b.provider.getLastServerSeq();

      expect(capturedKeys[0]).not.toBe(capturedKeys[1]);
    });

    it('generates different keys for different access tokens on same server', async () => {
      const capturedKeys: string[] = [];

      const a = buildProvider();
      a.storage.getLastServerSeq.mockImplementation((key: string) => {
        capturedKeys.push(key);
        return null;
      });
      a.cfgStore.load.mockResolvedValue({
        ...testConfig,
        baseUrl: 'https://server.com',
        accessToken: 'token-user-1',
      });
      await a.provider.getLastServerSeq();

      const b = buildProvider();
      b.storage.getLastServerSeq.mockImplementation((key: string) => {
        capturedKeys.push(key);
        return null;
      });
      b.cfgStore.load.mockResolvedValue({
        ...testConfig,
        baseUrl: 'https://server.com',
        accessToken: 'token-user-2',
      });
      await b.provider.getLastServerSeq();

      expect(capturedKeys[0]).not.toBe(capturedKeys[1]);
    });

    it('falls back to default key when config is missing', async () => {
      const { provider, cfgStore, storage } = buildProvider();
      cfgStore.load.mockResolvedValue(null);
      storage.getLastServerSeq.mockReturnValue(null);

      await provider.getLastServerSeq();

      expect(storage.getLastServerSeq).toHaveBeenCalledWith(
        expect.stringMatching(/^super_sync_last_server_seq_/),
      );
    });

    it('resets the cached key whenever setPrivateCfg fires (load called twice)', async () => {
      const { provider, cfgStore, storage } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      cfgStore.setComplete.mockResolvedValue(undefined);
      storage.getLastServerSeq.mockReturnValue(null);

      await provider.getLastServerSeq();
      const loadCallsBefore = cfgStore.load.mock.calls.length;

      await provider.setPrivateCfg(testConfig);
      await provider.getLastServerSeq();

      expect(cfgStore.load.mock.calls.length).toBeGreaterThan(loadCallsBefore);
    });
  });

  // #12689: a new token for the same account must not restart at seq 0.
  describe('cursor across tokens of one account', () => {
    const BASE_URL = 'https://sync.example.com';

    /** Unsigned, but shaped like the tokens the server issues. */
    const createToken = (claims: Record<string, unknown>): string =>
      ['header', JSON.stringify(claims), 'signature']
        .map((part) => Buffer.from(part).toString('base64url'))
        .join('.');
    const oldToken = createToken({ userId: 7, email: 'jö@example.com', iat: 1 });
    const newToken = createToken({ userId: 7, email: 'jö@example.com', iat: 2 });

    /** The key that versions up to v20.4 stored the cursor under. */
    const releasedKey = (token: string, baseUrl = BASE_URL): string =>
      `super_sync_last_server_seq_${`${baseUrl}|${token}`
        .split('')
        .reduce((acc, char) => ((acc << 5) - acc + char.charCodeAt(0)) | 0, 0)
        .toString(16)}`;

    const buildWithStore = (
      initialCfg: SuperSyncPrivateCfg,
    ): BuildProviderResult & { stored: Map<string, number> } => {
      const built = buildProvider();
      const stored = new Map<string, number>();
      built.storage.getLastServerSeq.mockImplementation(
        (key: string) => stored.get(key) ?? null,
      );
      built.storage.setLastServerSeq.mockImplementation((key: string, seq: number) => {
        stored.set(key, seq);
      });
      built.storage.removeLastServerSeq.mockImplementation((key: string) => {
        stored.delete(key);
      });
      let cfg = initialCfg;
      built.cfgStore.load.mockImplementation(async () => cfg);
      built.cfgStore.setComplete.mockImplementation(async (next: SuperSyncPrivateCfg) => {
        cfg = next;
      });
      return { ...built, stored };
    };

    it('keeps the cursor when a new token for the same account is saved', async () => {
      const { provider } = buildWithStore({ baseUrl: BASE_URL, accessToken: oldToken });
      await provider.setLastServerSeq(42);

      await provider.setPrivateCfg({ baseUrl: BASE_URL, accessToken: newToken });

      expect(await provider.getLastServerSeq()).toBe(42);
    });

    it('keeps the cursor when the sign-in drops the trailing slash of the URL', async () => {
      const { provider } = buildWithStore({
        baseUrl: `${BASE_URL}/`,
        accessToken: oldToken,
      });
      await provider.setLastServerSeq(42);

      await provider.setPrivateCfg({ baseUrl: BASE_URL, accessToken: newToken });

      expect(await provider.getLastServerSeq()).toBe(42);
    });

    it('starts at 0 for another account and for another server', async () => {
      const { provider } = buildWithStore({ baseUrl: BASE_URL, accessToken: oldToken });
      await provider.setLastServerSeq(42);

      await provider.setPrivateCfg({
        baseUrl: BASE_URL,
        accessToken: createToken({ userId: 8 }),
      });
      expect(await provider.getLastServerSeq()).toBe(0);

      await provider.setPrivateCfg({
        baseUrl: 'https://other.example.com',
        accessToken: newToken,
      });
      expect(await provider.getLastServerSeq()).toBe(0);
    });

    // #12709: the device must be asked which side to keep, so the cursor that
    // tells a return from a first join has to survive the other account.
    describe('return to an earlier account', () => {
      const otherAccount = {
        baseUrl: BASE_URL,
        accessToken: createToken({ userId: 8 }),
      };

      it.each([
        ['the same token', { baseUrl: BASE_URL, accessToken: oldToken }],
        ['a new token', { baseUrl: BASE_URL, accessToken: newToken }],
      ])('is reported with %s until the account is synced', async (_label, cfg) => {
        const { provider } = buildWithStore({ baseUrl: BASE_URL, accessToken: oldToken });
        await provider.setLastServerSeq(42);
        expect(await provider.isReturnToEarlierAccount()).toBe(false);
        await provider.setPrivateCfg(otherAccount);
        await provider.setLastServerSeq(5);

        await provider.setPrivateCfg(cfg);
        // Reading the cursor must not end the switch.
        expect(await provider.getLastServerSeq()).toBe(42);
        expect(await provider.isReturnToEarlierAccount()).toBe(true);

        await provider.setLastServerSeq(43);
        expect(await provider.isReturnToEarlierAccount()).toBe(false);
      });

      it('is reported for the same user id on another server', async () => {
        const { provider } = buildWithStore({ baseUrl: BASE_URL, accessToken: oldToken });
        await provider.setLastServerSeq(42);
        await provider.setPrivateCfg({
          baseUrl: 'https://other.example.com',
          accessToken: newToken,
        });
        await provider.setLastServerSeq(5);

        await provider.setPrivateCfg({ baseUrl: BASE_URL, accessToken: oldToken });

        expect(await provider.isReturnToEarlierAccount()).toBe(true);
      });

      it('is reported when only a released version stored the cursor', async () => {
        const { provider, stored } = buildWithStore(otherAccount);
        stored.set(releasedKey(oldToken), 42);
        stored.set(releasedKey(otherAccount.accessToken), 5);

        await provider.setPrivateCfg({ baseUrl: BASE_URL, accessToken: oldToken });

        expect(await provider.isReturnToEarlierAccount()).toBe(true);
      });

      it('is not reported when the account is joined for the first time', async () => {
        const { provider } = buildWithStore({ baseUrl: BASE_URL, accessToken: oldToken });
        await provider.setLastServerSeq(42);

        await provider.setPrivateCfg(otherAccount);

        expect(await provider.isReturnToEarlierAccount()).toBe(false);
        expect(await provider.isOtherAccountThanLastSynced()).toBe(true);
        await provider.setLastServerSeq(1);
        expect(await provider.isOtherAccountThanLastSynced()).toBe(false);
      });

      it('is not reported when one token is used on two addresses of a server', async () => {
        const home = { baseUrl: 'http://192.168.0.2:1900', accessToken: oldToken };
        const away = { baseUrl: BASE_URL, accessToken: oldToken };
        const { provider } = buildWithStore(home);
        await provider.setLastServerSeq(42);
        await provider.setPrivateCfg(away);
        await provider.setLastServerSeq(43);

        await provider.setPrivateCfg(home);

        expect(await provider.isReturnToEarlierAccount()).toBe(false);
      });
    });

    it('keeps the cursor when another account was entered but never synced', async () => {
      const { provider } = buildWithStore({ baseUrl: BASE_URL, accessToken: oldToken });
      await provider.setLastServerSeq(42);
      await provider.setPrivateCfg({
        baseUrl: BASE_URL,
        accessToken: createToken({ userId: 8 }),
      });
      expect(await provider.getLastServerSeq()).toBe(0);

      await provider.setPrivateCfg({ baseUrl: BASE_URL, accessToken: newToken });

      expect(await provider.getLastServerSeq()).toBe(42);
    });

    it('takes over the cursor of a released version and keeps it readable there', async () => {
      const { provider, stored } = buildWithStore({
        baseUrl: BASE_URL,
        accessToken: oldToken,
      });
      stored.set(releasedKey(oldToken), 42);

      expect(await provider.getLastServerSeq()).toBe(42);

      expect(stored.get(releasedKey(oldToken))).toBe(42);
      expect([...stored.values()]).toEqual([42, 42]);
    });

    it('takes it over when the new token is saved before any sync ran', async () => {
      const { provider, stored } = buildWithStore({
        baseUrl: BASE_URL,
        accessToken: oldToken,
      });
      stored.set(releasedKey(oldToken), 42);

      await provider.setPrivateCfg({ baseUrl: BASE_URL, accessToken: newToken });

      expect(await provider.getLastServerSeq()).toBe(42);
    });

    it('takes it over when rejected credentials are cleared before any sync ran', async () => {
      const { provider, stored } = buildWithStore({
        baseUrl: BASE_URL,
        accessToken: oldToken,
      });
      stored.set(releasedKey(oldToken), 42);

      await provider.clearAuthCredentials();
      await provider.setPrivateCfg({ baseUrl: BASE_URL, accessToken: newToken });

      expect(await provider.getLastServerSeq()).toBe(42);
    });

    it('writes every new cursor where a released version reads it', async () => {
      const { provider, stored } = buildWithStore({
        baseUrl: BASE_URL,
        accessToken: oldToken,
      });

      await provider.setLastServerSeq(42);
      expect(stored.get(releasedKey(oldToken))).toBe(42);

      await provider.setPrivateCfg({ baseUrl: BASE_URL, accessToken: newToken });
      await provider.getLastServerSeq();
      expect(stored.get(releasedKey(newToken))).toBe(42);
    });

    it.each([
      ['ahead, after going back to a released version', 50, 50],
      ['behind, left over from an earlier sign-in', 5, 42],
    ])(
      'continues at the higher cursor when the token entry is %s',
      async (_l, seq, expected) => {
        const { provider, stored } = buildWithStore({
          baseUrl: BASE_URL,
          accessToken: oldToken,
        });
        await provider.setLastServerSeq(42);
        stored.set(releasedKey(oldToken), seq);
        provider.invalidateCredentialCache();

        expect(await provider.getLastServerSeq()).toBe(expected);
        expect(stored.get(releasedKey(oldToken))).toBe(expected);
      },
    );

    it('keeps the cursor when signing out other devices', async () => {
      const { provider, fetchMock, stored } = buildWithStore({
        baseUrl: BASE_URL,
        accessToken: oldToken,
      });
      stored.set(releasedKey(oldToken), 42);
      fetchMock.mockResolvedValue(okResponse({ token: newToken }));

      await provider.signOutAllOtherDevices();

      expect(await provider.getLastServerSeq()).toBe(42);
      expect(stored.has(releasedKey(oldToken))).toBe(false);
      expect(stored.get(releasedKey(newToken))).toBe(42);
    });

    it('starts at 0 after deleteAllData, also right after the update', async () => {
      const { provider, fetchMock, stored } = buildWithStore({
        baseUrl: BASE_URL,
        accessToken: oldToken,
      });
      stored.set(releasedKey(oldToken), 42);
      fetchMock.mockResolvedValue(okResponse({ success: true }));

      await provider.deleteAllData();
      expect(stored.size).toBe(0);
      await provider.setPrivateCfg({ baseUrl: BASE_URL, accessToken: newToken });

      expect(await provider.getLastServerSeq()).toBe(0);
    });

    it.each([
      ['no payload', 'opaque-token'],
      ['a payload that is no JSON', 'a.b.c'],
      ['no user id', createToken({ email: 'a@example.com' })],
    ])('keys the cursor on the token when it has %s', async (_label, accessToken) => {
      const { provider, stored } = buildWithStore({ baseUrl: BASE_URL, accessToken });

      await provider.setLastServerSeq(42);

      expect([...stored.entries()]).toEqual([[releasedKey(accessToken), 42]]);
    });
  });

  describe('uploadSnapshot', () => {
    it('uploads snapshot with gzip compression', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ accepted: true, serverSeq: 5 }));

      const state = { tasks: [{ id: 'task-1', title: 'Test' }] };
      const result = await provider.uploadSnapshot(
        state,
        'client-1',
        'recovery',
        { clientA: 3 },
        1,
        undefined,
        'test-op-id-snapshot',
      );

      expect(result).toEqual({ accepted: true, serverSeq: 5 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://sync.example.com/api/sync/snapshot');
      expect(options.method).toBe('POST');
      const headers = options.headers as Headers;
      expect(headers.get('Authorization')).toBe('Bearer test-access-token');
      expect(headers.get('Content-Type')).toBe('application/json');
      expect(headers.get('Content-Encoding')).toBe('gzip');
    });

    it('sends gzip-compressed body', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ accepted: true }));

      await provider.uploadSnapshot(
        { data: 'test' },
        'client-1',
        'initial',
        {},
        1,
        undefined,
        'test-op-id-gzip',
      );

      const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      const body = options.body as Blob;
      expect(body).toBeInstanceOf(Blob);
      const bytes = await blobToUint8Array(body);
      expect(bytes[0]).toBe(0x1f);
      expect(bytes[1]).toBe(0x8b);
    });

    it('includes all required fields in payload', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      let capturedBody: Blob | null = null;
      fetchMock.mockImplementation(async (_url: unknown, options: unknown) => {
        capturedBody = (options as RequestInit).body as Blob;
        return okResponse({ accepted: true });
      });

      const state = { tasks: [] };
      await provider.uploadSnapshot(
        state,
        'client-1',
        'migration',
        { clientA: 5 },
        2,
        undefined,
        'test-op-id-fields',
        false,
        'REPAIR',
        'REPAIR',
        17,
      );

      expect(capturedBody).not.toBeNull();
      const payload = JSON.parse(await decompressGzip(capturedBody!));
      expect(payload.state).toEqual(state);
      expect(payload.clientId).toBe('client-1');
      expect(payload.reason).toBe('migration');
      expect(payload.requestId).toMatch(/^snapshot-v1-/);
      expect(payload.requestId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
      expect(payload.vectorClock).toEqual({ clientA: 5 });
      expect(payload.schemaVersion).toBe(2);
      expect(payload.snapshotOpType).toBe('REPAIR');
      expect(payload.repairBaseServerSeq).toBe(17);
    });

    it('produces a stable snapshot requestId for the same clientId+opId, regardless of state', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const bodies: Array<{ requestId: string }> = [];
      fetchMock.mockImplementation(async (_url: unknown, options: unknown) => {
        const decoded = JSON.parse(
          await decompressGzip((options as RequestInit).body as Blob),
        );
        bodies.push(decoded);
        return okResponse({ accepted: true });
      });

      await provider.uploadSnapshot(
        { tasks: [{ id: 'a' }] },
        'client-stable',
        'recovery',
        { c: 1 },
        2,
        undefined,
        'op-stable-1',
      );
      await provider.uploadSnapshot(
        { tasks: [{ id: 'a' }, { id: 'b' }] }, // different state
        'client-stable',
        'recovery',
        { c: 1 },
        2,
        undefined,
        'op-stable-1', // same opId
      );
      await provider.uploadSnapshot(
        { tasks: [{ id: 'a' }] },
        'client-stable',
        'recovery',
        { c: 1 },
        2,
        undefined,
        'op-stable-2', // different opId
      );

      expect(bodies[1].requestId).toBe(bodies[0].requestId);
      expect(bodies[2].requestId).not.toBe(bodies[0].requestId);
    });

    it('throws MissingCredentialsSPError when config is missing', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue(null);
      await expect(
        provider.uploadSnapshot(
          {},
          'client-1',
          'recovery',
          {},
          1,
          undefined,
          'test-op-id',
        ),
      ).rejects.toBeInstanceOf(MissingCredentialsSPError);
    });

    it('throws on API failure', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(
        errorResponse(413, 'Payload Too Large', 'Body too large'),
      );

      await expect(
        provider.uploadSnapshot(
          { largeData: 'x'.repeat(1000) },
          'client-1',
          'recovery',
          {},
          1,
          undefined,
          'test-op-id-error',
        ),
      ).rejects.toThrow(/HTTP 413/);
    });

    it('handles different snapshot reasons', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);

      for (const reason of ['initial', 'recovery', 'migration'] as const) {
        fetchMock.mockResolvedValueOnce(okResponse({ accepted: true }));

        await provider.uploadSnapshot(
          {},
          'client-1',
          reason,
          {},
          1,
          undefined,
          `test-op-id-${reason}`,
        );

        const [, options] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
        const payload = JSON.parse(await decompressGzip(options.body as Blob));
        expect(payload.reason).toBe(reason);
      }
    });

    it('compresses large payloads effectively', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      let capturedBody: Blob | null = null;
      fetchMock.mockImplementation(async (_url: unknown, options: unknown) => {
        capturedBody = (options as RequestInit).body as Blob;
        return okResponse({ accepted: true });
      });

      const largeState = {
        tasks: Array.from({ length: 100 }, (_, i) => ({
          id: `task-${i}`,
          title: `Task number ${i} with description`,
          done: false,
        })),
      };

      await provider.uploadSnapshot(
        largeState,
        'client-1',
        'recovery',
        {},
        1,
        undefined,
        'test-op-id-compress',
      );

      const originalSize = JSON.stringify({
        state: largeState,
        clientId: 'client-1',
        reason: 'recovery',
        vectorClock: {},
        schemaVersion: 1,
      }).length;

      expect(capturedBody).not.toBeNull();
      expect(capturedBody!.size).toBeLessThan(originalSize * 0.5);
    });
  });

  describe('native platform routing', () => {
    /**
     * The previous Jasmine spec used a `TestableSuperSyncProvider` subclass
     * to swap the `isNativePlatform` getter. Under the package's injected
     * `platformInfo` port that subclass is gone — we set the platform flag
     * at construction time and assert on the captured native HTTP executor
     * call.
     */
    const captureNativeRequest = (): {
      ctx: BuildProviderResult;
      requests: NativeHttpRequestConfig[];
    } => {
      const ctx = buildProvider({ isNativePlatform: true });
      const requests: NativeHttpRequestConfig[] = [];
      ctx.nativeHttpExecutor.mockImplementation(async (cfg: NativeHttpRequestConfig) => {
        requests.push(cfg);
        return {
          status: 200,
          headers: {},
          data: { results: [], latestSeq: 0 },
        } as NativeHttpResponse;
      });
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      return { ctx, requests };
    };

    it('routes uploadOps through nativeHttpExecutor when isNativePlatform=true', async () => {
      const { ctx, requests } = captureNativeRequest();
      await ctx.provider.uploadOps([createMockOperation()], 'client-1');
      expect(requests).toHaveLength(1);
      expect(requests[0].url).toBe('https://sync.example.com/api/sync/ops');
      expect(requests[0].method).toBe('POST');
      expect(requests[0].headers?.Authorization).toBe('Bearer test-access-token');
      expect(requests[0].headers?.['Content-Encoding']).toBe('gzip');
      expect(requests[0].headers?.['Content-Transfer-Encoding']).toBe('base64');
    });

    it('sends valid base64-encoded gzip data on native path', async () => {
      const { ctx, requests } = captureNativeRequest();
      const ops = [createMockOperation()];
      await ctx.provider.uploadOps(ops, 'client-1', 5);

      const base64 = requests[0].data as string;
      expect(typeof base64).toBe('string');
      expect(() => atob(base64)).not.toThrow();

      const decompressed = await decompressBase64Gzip(base64);
      const payload = JSON.parse(decompressed);
      expect(payload.ops).toEqual(ops);
      expect(payload.clientId).toBe('client-1');
      expect(payload.lastKnownServerSeq).toBe(5);
    });

    it('routes via fetch (not native) when isNativePlatform=false', async () => {
      const { provider, cfgStore, fetchMock, nativeHttpExecutor } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ results: [], latestSeq: 0 }));

      await provider.uploadOps([createMockOperation()], 'client-1');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(nativeHttpExecutor).not.toHaveBeenCalled();
      const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      const headers = options.headers as Headers;
      expect(headers.get('Content-Encoding')).toBe('gzip');
      expect(headers.get('Content-Transfer-Encoding')).toBeNull();
    });

    it('routes via native when only isAndroidWebView=true (legacy WebView shim)', async () => {
      const { provider, cfgStore, nativeHttpExecutor } = buildProvider({
        isNativePlatform: false,
        isAndroidWebView: true,
      });
      cfgStore.load.mockResolvedValue(testConfig);
      nativeHttpExecutor.mockResolvedValue({
        status: 200,
        headers: {},
        data: { results: [], latestSeq: 0 },
      });

      await provider.uploadOps([createMockOperation()], 'client-1');
      expect(nativeHttpExecutor).toHaveBeenCalledTimes(1);
    });

    it('native snapshot payload contains state, vectorClock, reason after decompression', async () => {
      const ctx = buildProvider({ isNativePlatform: true });
      const requests: NativeHttpRequestConfig[] = [];
      ctx.nativeHttpExecutor.mockImplementation(async (cfg: NativeHttpRequestConfig) => {
        requests.push(cfg);
        return {
          status: 200,
          headers: {},
          data: { accepted: true },
        } as NativeHttpResponse;
      });
      ctx.cfgStore.load.mockResolvedValue(testConfig);

      const state = { tasks: [{ id: 'task-1' }] };
      await ctx.provider.uploadSnapshot(
        state,
        'client-1',
        'migration',
        { clientA: 10 },
        2,
        true,
        'test-op-id-native',
      );

      const base64 = requests[0].data as string;
      const decompressed = await decompressBase64Gzip(base64);
      const payload = JSON.parse(decompressed);
      expect(payload.state).toEqual(state);
      expect(payload.clientId).toBe('client-1');
      expect(payload.reason).toBe('migration');
      expect(payload.vectorClock).toEqual({ clientA: 10 });
      expect(payload.schemaVersion).toBe(2);
      expect(payload.isPayloadEncrypted).toBe(true);
    });

    /**
     * Pre-existing quirk preserved by the move: a non-2xx native response
     * gets thrown as `Error("HTTP <status> — <reason>")` from the inner
     * `try`, which the outer `catch` hands to `_handleNativeRequestError`.
     * Because the broad-pattern `isRetryableUploadError` matches "500"
     * (and other 5xx codes), the user-facing message is rewritten to the
     * generic "Unable to connect" form. Web path does NOT have this
     * conversion — it surfaces the `HTTP <status> <statusText> — <reason>`
     * directly. Test asserts the preserved behavior.
     */
    it('native 5xx response surfaces as "Unable to connect" (preserved native quirk)', async () => {
      const ctx = buildProvider({ isNativePlatform: true });
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      ctx.nativeHttpExecutor.mockResolvedValue({
        status: 500,
        headers: {},
        data: { error: 'server overloaded' },
      });

      await expect(
        ctx.provider.uploadOps([createMockOperation()], 'client-1'),
      ).rejects.toThrow(
        'Unable to connect to SuperSync server. Check your internet connection.',
      );
    });

    it('native 4xx (non-auth) response is NOT rewritten — surfaces HTTP error', async () => {
      const ctx = buildProvider({ isNativePlatform: true });
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      ctx.nativeHttpExecutor.mockResolvedValue({
        status: 422,
        headers: {},
        data: { error: 'invalid op' },
      });

      await expect(
        ctx.provider.uploadOps([createMockOperation()], 'client-1'),
      ).rejects.toThrow(/^HTTP 422 — invalid op$/);
    });

    it('preserves structured errorCode on native non-2xx responses', async () => {
      const ctx = buildProvider({ isNativePlatform: true });
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      ctx.nativeHttpExecutor.mockResolvedValue({
        status: 413,
        headers: {},
        data: {
          error: 'Storage quota exceeded',
          errorCode: 'STORAGE_QUOTA_EXCEEDED',
        },
      });

      await expect(
        ctx.provider.uploadSnapshot(
          {},
          'client-1',
          'recovery',
          {},
          1,
          undefined,
          'test-op-id-native',
        ),
      ).rejects.toMatchObject({
        code: 'STORAGE_QUOTA_EXCEEDED',
        status: 413,
      });
    });

    it('throws fixed user-facing message (no native error interpolation) on transient native error', async () => {
      const { ctx } = captureNativeRequest();
      ctx.nativeHttpExecutor.mockRejectedValue(
        new Error('failed to fetch https://internal-host.invalid/api/sync/ops'),
      );

      let caught: Error | undefined;
      try {
        await ctx.provider.uploadOps([createMockOperation()], 'client-1');
      } catch (e) {
        caught = e as Error;
      }
      expect(caught?.message).toBe(
        'Unable to connect to SuperSync server. Check your internet connection.',
      );
      expect(isRetryableUploadError(caught)).toBe(true);
      // Privacy: the URL/hostname must NOT be in the user-facing message.
      expect(caught!.message).not.toContain('internal-host.invalid');
    });

    /**
     * Non-retryable foreign native errors (e.g. iOS TLS-cert errors) can
     * embed the resolved hostname in `.message`. Verify the user-facing
     * surface scrubs to a name-only form so dialogs / snacks don't leak.
     */
    it('scrubs non-retryable foreign native errors (e.g. TLS cert) to name-only surface', async () => {
      const ctx = buildProvider({ isNativePlatform: true });
      const { logger, spy } = createLoggerSpy();
      ctx.deps.logger = logger;
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      const tlsError = new Error(
        'SSL certificate problem: hostname mismatch for sync.example.com',
      );
      tlsError.name = 'TlsError';
      ctx.nativeHttpExecutor.mockRejectedValue(tlsError);

      let caught: Error | undefined;
      try {
        await ctx.provider.uploadOps([createMockOperation()], 'client-1');
      } catch (e) {
        caught = e as Error;
      }
      expect(caught?.message).toBe('SuperSync native request failed: TlsError');
      // Privacy: the hostname from the cert error must NOT leak.
      expect(caught!.message).not.toContain('sync.example.com');
      expect(caught!.message).not.toContain('hostname mismatch');
      for (const call of spy.error.mock.calls) {
        const serialized = JSON.stringify(call);
        expect(serialized).not.toContain('sync.example.com');
        expect(serialized).not.toContain('hostname mismatch');
      }
    });

    /**
     * #10219: on Android, CapacitorHttp rejects with an `Error` whose `.code` is
     * the Java exception class (`SSLHandshakeException`, …) and whose name is
     * plain "Error". The class name is the only safe detail that tells a
     * certificate failure from anything else, so it must reach the log and the
     * message; the hostname in `.message` must still not.
     */
    it('keeps the native error code of a foreign native error (Android exception class)', async () => {
      const ctx = buildProvider({ isNativePlatform: true });
      const { logger, spy } = createLoggerSpy();
      ctx.deps.logger = logger;
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      const androidError = Object.assign(
        new Error('Trust anchor for certification path not found: sync.example.com'),
        { code: 'SSLHandshakeException' },
      );
      ctx.nativeHttpExecutor.mockRejectedValue(androidError);

      let caught: Error | undefined;
      try {
        await ctx.provider.uploadOps([createMockOperation()], 'client-1');
      } catch (e) {
        caught = e as Error;
      }
      expect(caught?.message).toBe(
        'SuperSync native request failed: SSLHandshakeException',
      );
      expect(JSON.stringify(spy.error.mock.calls)).toContain(
        '"errorCode":"SSLHandshakeException"',
      );
      expect(JSON.stringify(spy.error.mock.calls)).not.toContain('sync.example.com');
      expect(caught!.message).not.toContain('sync.example.com');
    });

    it('ignores a native error code that is not a plain identifier', async () => {
      const ctx = buildProvider({ isNativePlatform: true });
      const { logger, spy } = createLoggerSpy();
      ctx.deps.logger = logger;
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      const oddError = Object.assign(new Error('boom'), {
        code: 'refused by sync.example.com',
      });
      ctx.nativeHttpExecutor.mockRejectedValue(oddError);

      let caught: Error | undefined;
      try {
        await ctx.provider.uploadOps([createMockOperation()], 'client-1');
      } catch (e) {
        caught = e as Error;
      }
      expect(caught?.message).toBe('SuperSync native request failed: Error');
      expect(JSON.stringify(spy.error.mock.calls)).not.toContain('sync.example.com');
    });

    /**
     * Regression: an earlier version of `_handleNativeRequestError`
     * used `error.message.startsWith('HTTP ')` to detect our own
     * thrown HTTP errors. That heuristic would have let a foreign
     * error with a coincidental "HTTP " prefix through unscrubbed,
     * leaking whatever followed. The current implementation tags our
     * own thrown errors with an internal class, so the foreign error
     * is scrubbed even when its message starts with "HTTP ".
     */
    it('scrubs foreign errors that coincidentally start with "HTTP " in the message', async () => {
      const ctx = buildProvider({ isNativePlatform: true });
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      const trickyError = new Error(
        'HTTP request from sync.example.com refused at 10.0.0.5',
      );
      trickyError.name = 'NetworkPolicyError';
      ctx.nativeHttpExecutor.mockRejectedValue(trickyError);

      let caught: Error | undefined;
      try {
        await ctx.provider.uploadOps([createMockOperation()], 'client-1');
      } catch (e) {
        caught = e as Error;
      }
      expect(caught?.message).toBe('SuperSync native request failed: NetworkPolicyError');
      expect(caught!.message).not.toContain('sync.example.com');
      expect(caught!.message).not.toContain('10.0.0.5');
    });

    /**
     * Our own thrown errors carry only scrubbed content (HTTP <status>,
     * AuthFailSPError, MissingCredentialsSPError) and must propagate
     * unchanged on the non-retryable native path.
     */
    it('preserves AuthFailSPError identity through non-retryable native path', async () => {
      const ctx = buildProvider({ isNativePlatform: true });
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      ctx.nativeHttpExecutor.mockResolvedValue({
        status: 401,
        headers: {},
        data: { error: 'token expired' },
      });

      await expect(
        ctx.provider.uploadOps([createMockOperation()], 'client-1'),
      ).rejects.toBeInstanceOf(AuthFailSPError);
    });
  });

  describe('Request timeout handling', () => {
    it('throws path-free timeout error on AbortError', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      const abortError = new DOMException('The operation was aborted', 'AbortError');
      fetchMock.mockRejectedValue(abortError);

      let caught: Error | undefined;
      try {
        await provider.downloadOps(0, 'client-1');
      } catch (e) {
        caught = e as Error;
      }
      expect(caught?.message).toContain('timeout after 75s');
      // Privacy: relative path (which includes excludeClient=client-1) MUST
      // NOT be interpolated into the thrown Error.message.
      expect(caught!.message).not.toContain('/api/sync/ops');
      expect(caught!.message).not.toContain('client-1');
    });

    it('passes AbortSignal to fetch', async () => {
      const { provider, cfgStore, fetchMock } = buildProvider();
      cfgStore.load.mockResolvedValue(testConfig);
      fetchMock.mockResolvedValue(okResponse({ ops: [], hasMore: false, latestSeq: 0 }));

      await provider.downloadOps(0, 'client-1');

      const [, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(options.signal).toBeDefined();
      expect(options.signal instanceof AbortSignal).toBe(true);
    });
  });

  describe('logger behavior', () => {
    it('does not log warning for fast requests', async () => {
      const { logger, spy } = createLoggerSpy();
      const ctx = buildProvider();
      ctx.deps.logger = logger;
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      ctx.fetchMock.mockResolvedValue(
        okResponse({ ops: [], hasMore: false, latestSeq: 100 }),
      );

      await ctx.provider.downloadOps(0, 'client-1');

      expect(spy.warn).not.toHaveBeenCalled();
    });

    it('logs error on fetch failure with safe meta only (no body, no URL)', async () => {
      const { logger, spy } = createLoggerSpy();
      const ctx = buildProvider();
      ctx.deps.logger = logger;
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      ctx.fetchMock.mockRejectedValue(new Error('Network error'));

      await expect(ctx.provider.downloadOps(0, 'client-1')).rejects.toThrow();

      expect(spy.error).toHaveBeenCalledWith(
        expect.stringContaining('SuperSync request failed'),
        undefined,
        expect.objectContaining({
          path: '/api/sync/ops?sinceSeq=0&excludeClient=client-1',
          errorName: 'Error',
        }),
      );
    });

    it('logs timeout errors with path metadata (path is safe in structured log)', async () => {
      const { logger, spy } = createLoggerSpy();
      const ctx = buildProvider();
      ctx.deps.logger = logger;
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      const abortError = new DOMException('The operation was aborted', 'AbortError');
      ctx.fetchMock.mockRejectedValue(abortError);

      await expect(ctx.provider.downloadOps(0, 'client-1')).rejects.toThrow();

      expect(spy.error).toHaveBeenCalledWith(
        expect.stringContaining('SuperSync request timeout'),
        undefined,
        expect.objectContaining({
          path: '/api/sync/ops?sinceSeq=0&excludeClient=client-1',
          timeoutMs: 75000,
        }),
      );
    });
  });

  describe('getEncryptKey', () => {
    it('returns the encryption key when encryption is enabled', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        ...testConfig,
        encryptKey: 'test-password-123',
        isEncryptionEnabled: true,
      });

      expect(await provider.getEncryptKey()).toBe('test-password-123');
    });

    it('returns undefined when encryption is disabled even if encryptKey is set', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        ...testConfig,
        encryptKey: 'test-password-123',
        isEncryptionEnabled: false,
      });

      expect(await provider.getEncryptKey()).toBeUndefined();
    });

    it('returns undefined when no encryption key is set', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        ...testConfig,
        isEncryptionEnabled: true,
      });

      expect(await provider.getEncryptKey()).toBeUndefined();
    });

    it('returns undefined when config is null', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue(null);
      expect(await provider.getEncryptKey()).toBeUndefined();
    });

    it('handles empty string encryption key', async () => {
      const { provider, cfgStore } = buildProvider();
      cfgStore.load.mockResolvedValue({
        ...testConfig,
        encryptKey: '',
        isEncryptionEnabled: true,
      });

      expect(await provider.getEncryptKey()).toBeUndefined();
    });
  });

  describe('privacy regression: no user content in error/log surface', () => {
    /**
     * Drives an HTTP-error path with a body that contains plausible user
     * content (task id + title + an embedded `accessToken`-shaped field)
     * and asserts the thrown error and captured logger meta contain
     * none of it. Pinned by multi-review consensus as a regression test
     * that future contributors can't accidentally regress without breaking
     * this spec.
     */
    it('captures no task id / title / token in logger meta or thrown Error.message', async () => {
      const sensitive =
        '{"error":"Token expired","taskId":"abc","title":"secret task title","accessToken":"leak"}';
      const { logger, spy } = createLoggerSpy();
      const ctx = buildProvider();
      ctx.deps.logger = logger;
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      ctx.fetchMock.mockResolvedValue(
        errorResponse(500, 'Internal Server Error', sensitive),
      );

      let caught: Error | undefined;
      try {
        await ctx.provider.downloadOps(0, 'client-1');
      } catch (e) {
        caught = e as Error;
      }
      expect(caught).toBeDefined();
      expect(caught!.message).not.toContain('secret task title');
      expect(caught!.message).not.toContain('taskId');
      expect(caught!.message).not.toContain('leak');

      const errorCalls = spy.error.mock.calls;
      for (const call of errorCalls) {
        const serialized = JSON.stringify(call);
        expect(serialized).not.toContain('secret task title');
        expect(serialized).not.toContain('"taskId"');
        expect(serialized).not.toContain('"accessToken":"leak"');
      }
    });

    it('logger.error catch-paths receive structured meta (no raw error objects)', async () => {
      const { logger, spy } = createLoggerSpy();
      const ctx = buildProvider();
      ctx.deps.logger = logger;
      ctx.cfgStore.load.mockResolvedValue(testConfig);
      ctx.fetchMock.mockRejectedValue(new Error('boom https://internal-host.invalid/'));

      await expect(ctx.provider.downloadOps(0, 'client-1')).rejects.toThrow();

      // SyncLogger.error signature is (msg, error?, meta?). SuperSync's
      // catch paths always pass `undefined` as the error arg (no raw
      // error object leaks).
      for (const call of spy.error.mock.calls) {
        expect(call[1]).toBeUndefined();
        expect(JSON.stringify(call)).not.toContain('internal-host.invalid');
      }
    });
  });
});

beforeEach(() => {
  vi.clearAllMocks();
});

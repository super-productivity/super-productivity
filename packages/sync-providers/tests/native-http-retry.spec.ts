import { describe, expect, it, vi } from 'vitest';
import {
  executeNativeRequestWithRetry,
  isTransientNetworkError,
  type NativeHttpExecutor,
  type NativeHttpRequestConfig,
  type NativeHttpResponse,
} from '../src/http';
import { createMockSyncLogger } from './helpers/sync-logger';

const successResponse: NativeHttpResponse = {
  status: 200,
  headers: {},
  data: 'ok',
  url: 'https://example.com/api',
};

const baseConfig: NativeHttpRequestConfig = {
  url: 'https://example.com/api',
  method: 'POST',
  headers: { Authorization: 'Bearer test' },
  data: 'test-data',
};

const noopLogger = createMockSyncLogger;

describe('isTransientNetworkError', () => {
  // A browser's fetch rejects with a bare TypeError when the request got no
  // answer (offline, DNS, CORS). Since the PWA worker passes that through
  // (#12000), Dropbox/OneDrive must treat it as a network failure.
  describe('browser fetch failures', () => {
    it.each([
      ['Chromium', 'Failed to fetch'],
      ['Safari', 'Load failed'],
      ['Firefox', 'NetworkError when attempting to fetch resource.'],
    ])('returns true for the %s fetch TypeError', (_browser, message) => {
      expect(isTransientNetworkError(new TypeError(message))).toBe(true);
    });

    it('returns false for an unrelated TypeError', () => {
      expect(
        isTransientNetworkError(new TypeError('Cannot read properties of undefined')),
      ).toBe(false);
    });
  });

  describe('iOS error.code detection (NSURLErrorDomain)', () => {
    it('returns true for NSURLErrorDomain code', () => {
      const error = Object.assign(new Error('Some localized message'), {
        code: 'NSURLErrorDomain',
      });
      expect(isTransientNetworkError(error)).toBe(true);
    });

    it('returns true for NSURLErrorDomain even with non-English message', () => {
      const error = Object.assign(
        new Error('Die Netzwerkverbindung wurde unterbrochen.'),
        { code: 'NSURLErrorDomain' },
      );
      expect(isTransientNetworkError(error)).toBe(true);
    });

    it('returns true for NSURLErrorDomain with empty message', () => {
      const error = Object.assign(new Error(''), { code: 'NSURLErrorDomain' });
      expect(isTransientNetworkError(error)).toBe(true);
    });
  });

  describe('Android error.code detection', () => {
    it('returns true for SocketTimeoutException', () => {
      const error = Object.assign(new Error('timeout'), {
        code: 'SocketTimeoutException',
      });
      expect(isTransientNetworkError(error)).toBe(true);
    });

    it('returns true for UnknownHostException', () => {
      const error = Object.assign(new Error('host not found'), {
        code: 'UnknownHostException',
      });
      expect(isTransientNetworkError(error)).toBe(true);
    });

    it('returns true for ConnectException', () => {
      const error = Object.assign(new Error('connection refused'), {
        code: 'ConnectException',
      });
      expect(isTransientNetworkError(error)).toBe(true);
    });

    it('returns true for custom WebDavHttp NETWORK_ERROR', () => {
      const error = Object.assign(new Error('connection reset'), {
        code: 'NETWORK_ERROR',
      });
      expect(isTransientNetworkError(error)).toBe(true);
    });

    it('returns true for custom WebDavHttp TIMEOUT_ERROR', () => {
      const error = Object.assign(new Error('request took too long'), {
        code: 'TIMEOUT_ERROR',
      });
      expect(isTransientNetworkError(error)).toBe(true);
    });

    it('returns false for custom WebDavHttp SSL_ERROR', () => {
      const error = Object.assign(new Error('certificate rejected'), {
        code: 'SSL_ERROR',
      });
      expect(isTransientNetworkError(error)).toBe(false);
    });
  });

  describe('Fallback string matching', () => {
    it('returns true for "network connection was lost"', () => {
      expect(isTransientNetworkError(new Error('The network connection was lost.'))).toBe(
        true,
      );
    });

    it('returns true for "timed out"', () => {
      expect(isTransientNetworkError(new Error('The request timed out.'))).toBe(true);
    });

    it('returns true for "internet connection appears to be offline"', () => {
      expect(
        isTransientNetworkError(
          new Error('The Internet connection appears to be offline.'),
        ),
      ).toBe(true);
    });

    it('returns true for "not connected to the internet"', () => {
      expect(isTransientNetworkError(new Error('not connected to the internet'))).toBe(
        true,
      );
    });

    it('returns true for "hostname could not be found"', () => {
      expect(
        isTransientNetworkError(
          new Error('A server with the specified hostname could not be found.'),
        ),
      ).toBe(true);
    });

    it('returns true for "cannot find host"', () => {
      expect(isTransientNetworkError(new Error('cannot find host'))).toBe(true);
    });

    it('returns true for "could not connect to the server"', () => {
      expect(isTransientNetworkError(new Error('Could not connect to the server.'))).toBe(
        true,
      );
    });

    it('returns true for "cannot connect to host"', () => {
      expect(isTransientNetworkError(new Error('cannot connect to host'))).toBe(true);
    });

    it('returns true for Android "Unable to resolve host" message', () => {
      expect(
        isTransientNetworkError(
          new Error(
            'Unable to resolve host "sync.example.com": No address associated with hostname',
          ),
        ),
      ).toBe(true);
    });

    it('returns true for custom WebDavHttp "Network error: Unable to resolve host"', () => {
      expect(
        isTransientNetworkError(new Error('Network error: Unable to resolve host')),
      ).toBe(true);
    });

    it('is case-insensitive', () => {
      expect(isTransientNetworkError(new Error('THE NETWORK CONNECTION WAS LOST'))).toBe(
        true,
      );
    });

    it('returns true for non-Error string with transient message', () => {
      expect(isTransientNetworkError('network connection was lost')).toBe(true);
    });
  });

  describe('Negative cases', () => {
    it('returns false for auth errors', () => {
      expect(isTransientNetworkError(new Error('Unauthorized'))).toBe(false);
    });

    it('returns false for arbitrary errors', () => {
      expect(isTransientNetworkError(new Error('Something unexpected happened'))).toBe(
        false,
      );
    });

    it('returns false for HTTP status errors', () => {
      expect(isTransientNetworkError(new Error('HTTP 409 Conflict'))).toBe(false);
    });

    it('returns false for non-Error string without transient message', () => {
      expect(isTransientNetworkError('some other string')).toBe(false);
    });

    it('returns false for null', () => {
      expect(isTransientNetworkError(null)).toBe(false);
    });

    it('returns false for undefined', () => {
      expect(isTransientNetworkError(undefined)).toBe(false);
    });

    it('returns false for empty string', () => {
      expect(isTransientNetworkError('')).toBe(false);
    });

    it('returns false for unrecognized error.code', () => {
      const error = Object.assign(new Error('some error'), { code: 'SomeOtherDomain' });
      expect(isTransientNetworkError(error)).toBe(false);
    });
  });
});

describe('executeNativeRequestWithRetry', () => {
  const collectDelays = (): {
    delays: number[];
    delay: (ms: number) => Promise<void>;
  } => {
    const delays: number[] = [];
    return {
      delays,
      delay: async (ms) => {
        delays.push(ms);
      },
    };
  };

  it('returns response on first success', async () => {
    const executor = vi.fn<NativeHttpExecutor>().mockResolvedValue(successResponse);
    const { delays, delay } = collectDelays();

    const result = await executeNativeRequestWithRetry(baseConfig, {
      executor,
      label: 'Test',
      delay,
    });

    expect(result).toBe(successResponse);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });

  it('retries on transient error and succeeds', async () => {
    const transientError = Object.assign(new Error('connection lost'), {
      code: 'NSURLErrorDomain',
    });
    const executor = vi
      .fn<NativeHttpExecutor>()
      .mockRejectedValueOnce(transientError)
      .mockResolvedValueOnce(successResponse);
    const { delays, delay } = collectDelays();

    const result = await executeNativeRequestWithRetry(baseConfig, {
      executor,
      label: 'Test',
      delay,
    });

    expect(result).toBe(successResponse);
    expect(executor).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([1500]);
  });

  it('retries twice and succeeds on third attempt', async () => {
    const transientError = Object.assign(new Error('timeout'), {
      code: 'SocketTimeoutException',
    });
    const executor = vi
      .fn<NativeHttpExecutor>()
      .mockRejectedValueOnce(transientError)
      .mockRejectedValueOnce(transientError)
      .mockResolvedValueOnce(successResponse);
    const { delays, delay } = collectDelays();

    const result = await executeNativeRequestWithRetry(baseConfig, {
      executor,
      label: 'Test',
      delay,
    });

    expect(result).toBe(successResponse);
    expect(executor).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([1500, 3000]);
  });

  it('throws after exhausting all retries for transient errors', async () => {
    const transientError = Object.assign(new Error('network lost'), {
      code: 'NSURLErrorDomain',
    });
    const executor = vi.fn<NativeHttpExecutor>().mockRejectedValue(transientError);
    const { delays, delay } = collectDelays();

    await expect(
      executeNativeRequestWithRetry(baseConfig, { executor, label: 'Test', delay }),
    ).rejects.toBe(transientError);
    expect(executor).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([1500, 3000]);
  });

  it('immediately throws non-transient errors without retrying', async () => {
    const nonTransientError = new Error('Unauthorized');
    const executor = vi.fn<NativeHttpExecutor>().mockRejectedValue(nonTransientError);
    const { delays, delay } = collectDelays();

    await expect(
      executeNativeRequestWithRetry(baseConfig, { executor, label: 'Test', delay }),
    ).rejects.toBe(nonTransientError);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });

  it('passes correct config to the executor', async () => {
    const executor = vi.fn<NativeHttpExecutor>().mockResolvedValue(successResponse);
    const { delay } = collectDelays();
    const config: NativeHttpRequestConfig = {
      url: 'https://api.example.com/test',
      method: 'GET',
      headers: { Authorization: 'Bearer abc' },
      data: 'payload',
      responseType: 'json',
      connectTimeout: 5000,
      readTimeout: 60000,
    };

    await executeNativeRequestWithRetry(config, { executor, label: 'Test', delay });

    expect(executor).toHaveBeenCalledWith({
      url: 'https://api.example.com/test',
      method: 'GET',
      headers: { Authorization: 'Bearer abc' },
      data: 'payload',
      responseType: 'json',
      connectTimeout: 5000,
      readTimeout: 60000,
    });
  });

  it('uses default responseType, connectTimeout, and readTimeout', async () => {
    const executor = vi.fn<NativeHttpExecutor>().mockResolvedValue(successResponse);
    const { delay } = collectDelays();

    await executeNativeRequestWithRetry(baseConfig, { executor, label: 'Test', delay });

    expect(executor).toHaveBeenCalledWith(
      expect.objectContaining({
        responseType: 'text',
        connectTimeout: 30000,
        readTimeout: 120000,
      }),
    );
  });

  it('logs a warn entry with safe meta on each retry', async () => {
    const transientError = Object.assign(new Error('connection lost'), {
      code: 'NSURLErrorDomain',
    });
    const executor = vi
      .fn<NativeHttpExecutor>()
      .mockRejectedValueOnce(transientError)
      .mockResolvedValueOnce(successResponse);
    const config: NativeHttpRequestConfig = {
      ...baseConfig,
      url: 'https://user:secret@example.com:8443/private/sync.json?token=abc#frag',
    };
    const { delay } = collectDelays();
    const logger = noopLogger();

    await executeNativeRequestWithRetry(config, {
      executor,
      label: 'Test',
      logger,
      delay,
    });

    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [message, meta] = (logger.warn as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(message).toContain('Test transient network error');
    expect(meta).toMatchObject({
      url: 'example.com:8443',
      attempt: 1,
      maxRetries: 2,
      delayMs: 1500,
      errorName: 'Error',
      errorCode: 'NSURLErrorDomain',
    });
    expect(JSON.stringify(meta)).not.toContain('user');
    expect(JSON.stringify(meta)).not.toContain('secret');
    expect(JSON.stringify(meta)).not.toContain('private');
    expect(JSON.stringify(meta)).not.toContain('token');
    expect(JSON.stringify(meta)).not.toContain('frag');
  });

  it('does not retry when maxRetries is 0', async () => {
    const transientError = Object.assign(new Error('connection lost'), {
      code: 'NSURLErrorDomain',
    });
    const executor = vi.fn<NativeHttpExecutor>().mockRejectedValue(transientError);
    const { delays, delay } = collectDelays();

    await expect(
      executeNativeRequestWithRetry(baseConfig, {
        executor,
        label: 'Test',
        delay,
        maxRetries: 0,
      }),
    ).rejects.toBe(transientError);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });

  it('runs with a default noop logger when none is provided', async () => {
    const transientError = Object.assign(new Error('timeout'), {
      code: 'SocketTimeoutException',
    });
    const executor = vi
      .fn<NativeHttpExecutor>()
      .mockRejectedValueOnce(transientError)
      .mockResolvedValueOnce(successResponse);
    const { delay } = collectDelays();

    await expect(
      executeNativeRequestWithRetry(baseConfig, { executor, delay }),
    ).resolves.toBe(successResponse);
  });
});

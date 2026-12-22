import { describe, it, expect, vi, beforeEach } from 'vitest';

// vi.hoisted runs before vi.mock (both are hoisted, but vi.hoisted first)
const jwtSignSpy = vi.hoisted(() => {
  // Must set JWT_SECRET before auth.ts loads (getJwtSecret runs at module scope)
  process.env.JWT_SECRET = 'a'.repeat(32);
  return vi.fn().mockReturnValue('mock-jwt-token');
});

// The global setup.ts mocks '../src/auth' with only verifyToken.
// We need the real replaceToken, so override with importOriginal.
vi.mock('../src/auth', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    // Keep verifyToken mocked (from setup.ts pattern)
    verifyToken: vi
      .fn()
      .mockResolvedValue({ valid: true, userId: 1, email: 'test@test.com' }),
  };
});

// Spy on jwt.sign to capture its arguments
// Must include JsonWebTokenError/TokenExpiredError since auth.ts destructures them from the jwt namespace
vi.mock('jsonwebtoken', () => {
  class JsonWebTokenError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'JsonWebTokenError';
    }
  }
  class TokenExpiredError extends JsonWebTokenError {
    expiredAt: Date;
    constructor(message: string, expiredAt: Date) {
      super(message);
      this.name = 'TokenExpiredError';
      this.expiredAt = expiredAt;
    }
  }
  return {
    default: {
      sign: (...args: unknown[]) => jwtSignSpy(...args),
      verify: vi.fn(),
      JsonWebTokenError,
      TokenExpiredError,
    },
    sign: (...args: unknown[]) => jwtSignSpy(...args),
    verify: vi.fn(),
    JsonWebTokenError,
    TokenExpiredError,
  };
});

// Mock logger to suppress output
vi.mock('../src/logger', () => ({
  Logger: {
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  },
}));

import { replaceToken } from '../src/auth';
import { prisma } from '../src/db';

describe('replaceToken', () => {
  const txExecuteRaw = vi.fn().mockResolvedValue(0);

  beforeEach(() => {
    vi.clearAllMocks();

    // Default: $transaction calls the callback with a mock tx
    vi.mocked(prisma.$transaction).mockImplementation(
      async (cb: (tx: unknown) => unknown) => {
        const tx = {
          $executeRaw: txExecuteRaw,
          user: {
            update: vi.fn().mockResolvedValue({ tokenVersion: 5 }),
          },
        };
        return cb(tx);
      },
    );
  });

  it('should sign a token without an end date (#12728)', async () => {
    await replaceToken(1, 'user@example.com');

    expect(jwtSignSpy).toHaveBeenCalledTimes(1);
    const [payload, , options] = jwtSignSpy.mock.calls[0];
    expect(payload).not.toHaveProperty('exp');
    expect(options?.expiresIn).toBeUndefined();
  });

  it('should include incremented tokenVersion in JWT payload', async () => {
    vi.mocked(prisma.$transaction).mockImplementation(
      async (cb: (tx: unknown) => unknown) => {
        const tx = {
          $executeRaw: txExecuteRaw,
          user: {
            update: vi.fn().mockResolvedValue({ tokenVersion: 42 }),
          },
        };
        return cb(tx);
      },
    );

    await replaceToken(1, 'user@example.com');

    expect(jwtSignSpy).toHaveBeenCalledTimes(1);
    const [payload] = jwtSignSpy.mock.calls[0];
    expect(payload).toEqual(
      expect.objectContaining({
        userId: 1,
        email: 'user@example.com',
        tokenVersion: 42,
      }),
    );
  });

  it('revokes capture grants in the same transaction', async () => {
    await replaceToken(1, 'user@example.com');

    expect(String(txExecuteRaw.mock.calls[0][0].join('?'))).toContain(
      'UPDATE capture_grants SET revoked_at',
    );
  });

  it('should return the correct user info and token', async () => {
    const result = await replaceToken(7, 'test@test.com');

    expect(result).toEqual({
      token: 'mock-jwt-token',
      user: { id: 7, email: 'test@test.com' },
    });
  });

  it('should increment tokenVersion via transaction', async () => {
    let capturedUpdateArgs: unknown = null;
    vi.mocked(prisma.$transaction).mockImplementation(
      async (cb: (tx: unknown) => unknown) => {
        const tx = {
          $executeRaw: txExecuteRaw,
          user: {
            update: vi.fn().mockImplementation(async (args: unknown) => {
              capturedUpdateArgs = args;
              return { tokenVersion: 10 };
            }),
          },
        };
        return cb(tx);
      },
    );

    await replaceToken(3, 'user@example.com');

    expect(capturedUpdateArgs).toEqual(
      expect.objectContaining({
        where: { id: 3 },
        data: { tokenVersion: { increment: 1 } },
        select: { tokenVersion: true },
      }),
    );
  });
});

/** Stands in for the database and the sign-in. Specs with a real database unmock both. */
import { beforeEach, vi } from 'vitest';

vi.mock('../src/db', () => {
  const prisma = {
    $transaction: vi.fn(async (what: unknown) =>
      typeof what === 'function' ? what(prisma) : Promise.all(what as Promise<unknown>[]),
    ),
    syncDevice: {
      upsert: vi.fn(),
      count: vi.fn().mockResolvedValue(1),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    user: { findUnique: vi.fn(), update: vi.fn() },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn().mockResolvedValue(0),
  };
  return { prisma };
});

vi.mock('../src/auth', () => ({
  verifyToken: vi
    .fn()
    .mockResolvedValue({ valid: true, userId: 1, email: 'test@test.com' }),
  VERIFICATION_TOKEN_EXPIRY_MS: 24 * 60 * 60 * 1000,
  MAX_VERIFICATION_RESEND_COUNT: 20,
  verifyEmail: vi.fn().mockResolvedValue(true),
  getVerificationPreview: vi.fn().mockResolvedValue(null),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

import { prisma } from './db';
import * as jwt from 'jsonwebtoken';
const { JsonWebTokenError } = jwt;
import { Logger } from './logger';
import { randomBytes } from 'crypto';
import { matchCodeForCredentialId } from './match-code';
import { sendLoginMagicLinkEmail, sendVerificationEmail } from './email';
import { loadConfigFromEnv, isConsentRequired } from './config';
import { Prisma } from '@prisma/client';
import { authCache } from './auth-cache';
import { getDefaultStorageQuotaBytes } from './sync/services/storage-quota.service';
import { revokeAllCaptureGrants } from './capture/capture-grant.store';

// Auth constants
const MIN_JWT_SECRET_LENGTH = 32;

// Account tokens have no end date, regardless of authentication method: a device
// keeps its token for good and no released app can renew it, so an end date
// stops its sync (#12728). Raising the account's `tokenVersion` revokes them.
// Tokens signed before that carry a 365-day `exp`, which is ignored. The 7-day
// ones from before February 2026 are long dead and must not come back to life.
const IGNORED_EXPIRY_LIFETIME_S = 365 * 24 * 60 * 60;

export const VERIFICATION_TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours
export const MAX_VERIFICATION_RESEND_COUNT = 20;
const REGISTRATION_SUCCESS_MESSAGE =
  'Registration successful. Please check your email to verify your account.';
const LOGIN_MAGIC_LINK_EXPIRY_MS = 15 * 60 * 1000; // 15 minutes

export const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error(
      'JWT_SECRET environment variable is required. ' +
        `Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`,
    );
  }
  if (secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters for security`,
    );
  }
  return secret;
};

const JWT_SECRET = getJwtSecret();

export const verifyEmail = async (token: string): Promise<boolean> => {
  const pendingPasskey = await prisma.pendingPasskeyRegistration.findUnique({
    where: { verificationToken: token },
  });

  if (pendingPasskey) {
    if (pendingPasskey.verificationTokenExpiresAt < BigInt(Date.now())) {
      throw new Error('Verification token has expired');
    }

    const activated = await prisma.$transaction(async (tx) => {
      const claim = await tx.user.updateMany({
        where: { id: pendingPasskey.userId, isVerified: 0 },
        data: {
          isVerified: 1,
          verificationToken: null,
          verificationTokenExpiresAt: null,
          verificationResendCount: 0,
        },
      });
      if (claim.count !== 1) return false;

      // Only the credential carried by this exact email link is trusted. Other
      // attempts for the same address may have been initiated by someone else.
      await tx.passkey.deleteMany({ where: { userId: pendingPasskey.userId } });
      await tx.passkey.create({
        data: {
          userId: pendingPasskey.userId,
          credentialId: pendingPasskey.credentialId,
          publicKey: pendingPasskey.publicKey,
          counter: pendingPasskey.counter,
          transports: pendingPasskey.transports,
        },
      });
      await tx.pendingPasskeyRegistration.deleteMany({
        where: { userId: pendingPasskey.userId },
      });
      return true;
    });

    if (!activated) throw new Error('Invalid verification token');
    authCache.invalidate(pendingPasskey.userId);
    Logger.info(`User verified with passkey (ID: ${pendingPasskey.userId})`);
    return true;
  }

  const user = await prisma.user.findFirst({
    where: { verificationToken: token },
  });

  if (!user) {
    throw new Error('Invalid verification token');
  }

  if (
    user.verificationTokenExpiresAt &&
    user.verificationTokenExpiresAt < BigInt(Date.now())
  ) {
    throw new Error('Verification token has expired');
  }

  const verified = await prisma.$transaction(async (tx) => {
    const claim = await tx.user.updateMany({
      where: { id: user.id, isVerified: 0, verificationToken: token },
      data: {
        isVerified: 1,
        verificationToken: null,
        verificationTokenExpiresAt: null,
        verificationResendCount: 0,
      },
    });
    if (claim.count !== 1) return false;

    // Reaching the user-token path means this is a magic-link registration:
    // passkey registration tokens live only in pendingPasskeyRegistration.
    // Email ownership does not prove ownership of a separately submitted key.
    await tx.passkey.deleteMany({ where: { userId: user.id } });
    await tx.pendingPasskeyRegistration.deleteMany({ where: { userId: user.id } });
    return true;
  });
  if (!verified) throw new Error('Invalid verification token');

  // AUTH_CACHE_INVALIDATION: drop any negative (isVerified:false) entry so the
  // now-verified user isn't denied for up to the cache TTL, and so the cache
  // stays correct if a verified -> unverified path is ever added.
  authCache.invalidate(user.id);

  Logger.info(`User verified (ID: ${user.id})`);
  return true;
};

/**
 * What a verification link would activate, without activating it (#9032).
 *
 * The emailed link must disambiguate which pending credential it
 * authorizes before the owner confirms: email ownership alone does not
 * prove ownership of a separately submitted passkey. Returns `null`
 * for unknown or expired tokens, so the confirmation page can refuse
 * without revealing anything about the account.
 */
export interface VerificationPreview {
  kind: 'passkey' | 'magic-link';
  email: string;
  /** Same short code the register response showed, for eyeball comparison. */
  matchCode?: string;
}

export const getVerificationPreview = async (
  token: string,
): Promise<VerificationPreview | null> => {
  const pendingPasskey = await prisma.pendingPasskeyRegistration.findUnique({
    where: { verificationToken: token },
    include: { user: true },
  });

  if (pendingPasskey) {
    if (pendingPasskey.verificationTokenExpiresAt < BigInt(Date.now())) {
      return null;
    }
    return {
      kind: 'passkey',
      email: pendingPasskey.user.email,
      matchCode: matchCodeForCredentialId(pendingPasskey.credentialId),
    };
  }

  const user = await prisma.user.findFirst({
    where: { verificationToken: token },
  });

  if (!user) return null;
  if (
    user.verificationTokenExpiresAt &&
    user.verificationTokenExpiresAt < BigInt(Date.now())
  ) {
    return null;
  }

  return {
    kind: 'magic-link',
    email: user.email,
  };
};

/**
 * A normal account token, the same as login issues. The caller must have read
 * `tokenVersion` under a lock on the user row, so a concurrent sign-out wins.
 */
export const signAccountToken = (
  userId: number,
  email: string,
  tokenVersion: number,
): string => jwt.sign({ userId, email, tokenVersion }, JWT_SECRET);

/**
 * Revoke all existing tokens for a user by incrementing their token version.
 * Call this when the user explicitly logs out all devices.
 */
export const revokeAllTokens = async (userId: number): Promise<void> => {
  // AUTH_CACHE_INVALIDATION: keep adjacent to tokenVersion writes.
  authCache.invalidate(userId);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });
    await revokeAllCaptureGrants(tx, userId);
  });
  // AUTH_CACHE_INVALIDATION: keep adjacent to tokenVersion writes.
  authCache.invalidate(userId);
  Logger.info(`All tokens revoked for user ${userId}`);
};

/**
 * Replace the current JWT with a new one.
 * This invalidates all existing tokens (including the current one) and returns a fresh token.
 */
export const replaceToken = async (
  userId: number,
  email: string,
): Promise<{ token: string; user: { id: number; email: string } }> => {
  // AUTH_CACHE_INVALIDATION: keep adjacent to tokenVersion writes.
  authCache.invalidate(userId);
  // Use transaction to ensure atomicity of version increment and read
  const newTokenVersion = await prisma.$transaction(async (tx) => {
    // Increment token version to invalidate all existing tokens
    const user = await tx.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
      select: { tokenVersion: true },
    });
    await revokeAllCaptureGrants(tx, userId);
    return user.tokenVersion;
  });
  // AUTH_CACHE_INVALIDATION: keep adjacent to tokenVersion writes.
  authCache.invalidate(userId);

  const token = signAccountToken(userId, email, newTokenVersion);

  Logger.info(`Token replaced for user ${userId} (new version: ${newTokenVersion})`);

  return { token, user: { id: userId, email } };
};

export type TokenVerificationResult =
  | { valid: true; userId: number; email: string; tokenVersion: number }
  | { valid: false; reason: string };

export type AccountTokenVersionResult =
  | { valid: true }
  | { valid: false; reason: string };

/**
 * The account half of token verification: the user exists, is verified, and
 * `tokenVersion` is still current (no revocation since it was issued). Shared
 * by `verifyToken` and the WebSocket ticket (`ws-ticket.ts`), so a ticket
 * minted just before a token replacement is refused like the token itself.
 * Database errors propagate.
 */
export const verifyAccountTokenVersion = async (
  userId: number,
  tokenVersion: number,
): Promise<AccountTokenVersionResult> => {
  const cachedUser = authCache.get(userId);
  if (cachedUser && cachedUser.isVerified && cachedUser.tokenVersion === tokenVersion) {
    return { valid: true };
  }
  const cacheVersionBeforeRead = authCache.getInvalidationVersion(userId);

  // Verify user exists, is verified, and token version matches
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, tokenVersion: true, isVerified: true },
  });

  if (!user) {
    Logger.warn(`Token verification failed: User ${userId} not found in DB`);
    return { valid: false, reason: 'Account unavailable' };
  }

  if (!user.isVerified) {
    Logger.warn(`Token verification failed: User ${userId} is not verified`);
    authCache.setIfCurrent(userId, user.tokenVersion ?? 0, false, cacheVersionBeforeRead);
    return { valid: false, reason: 'Account unavailable' };
  }

  // Check token version - if it doesn't match, the token has been revoked
  // (e.g., user used "Revoke & Replace Token"). Tokens without version are treated as version 0.
  const currentVersion = user.tokenVersion ?? 0;
  if (tokenVersion !== currentVersion) {
    Logger.warn(
      `Token verification failed: Token version mismatch for user ${userId} ` +
        `(token: ${tokenVersion}, current: ${currentVersion})`,
    );
    return {
      valid: false,
      reason: 'Token was revoked. Please log in again to get a new token.',
    };
  }

  authCache.setIfCurrent(userId, currentVersion, true, cacheVersionBeforeRead);
  return { valid: true };
};

interface AccountTokenPayload {
  userId: number;
  email: string;
  tokenVersion?: number;
  iat?: number;
  exp?: number;
}

const isPastShortExpiry = ({ iat = 0, exp }: AccountTokenPayload): boolean =>
  exp !== undefined && exp - iat < IGNORED_EXPIRY_LIFETIME_S && exp * 1000 <= Date.now();

export const verifyToken = async (token: string): Promise<TokenVerificationResult> => {
  try {
    const payload = await new Promise<AccountTokenPayload>((resolve, reject) => {
      jwt.verify(token, JWT_SECRET, { ignoreExpiration: true }, (err, decoded) => {
        if (err) return reject(err);
        resolve(decoded as AccountTokenPayload);
      });
    });

    if (isPastShortExpiry(payload)) {
      return {
        valid: false,
        reason: 'Token expired. Please log in again to get a new token.',
      };
    }

    const tokenVersion = payload.tokenVersion ?? 0;
    const account = await verifyAccountTokenVersion(payload.userId, tokenVersion);
    if (!account.valid) return account;
    return { valid: true, userId: payload.userId, email: payload.email, tokenVersion };
  } catch (err) {
    // Only treat actual JWT errors as "Invalid token" (NotBeforeError extends JsonWebTokenError).
    // Database errors must propagate as 500s, not masquerade as auth failures.
    if (err instanceof JsonWebTokenError) {
      return { valid: false, reason: 'Invalid token' };
    }
    const errMsg =
      err instanceof Error ? `[${err.name}] ${err.message}` : 'non-Error value';
    Logger.error(`Token verification failed due to unexpected error: ${errMsg}`);
    throw err;
  }
};

/**
 * Request a magic link for passwordless login.
 * Generates a login token, stores it in the database, and sends an email.
 * Always returns success message to prevent email enumeration.
 */
export const requestLoginMagicLink = async (
  email: string,
  connectRequestId?: string,
): Promise<{ message: string }> => {
  const successMessage = {
    message: 'If an account with that email exists, a login link has been sent.',
  };

  const user = await prisma.user.findUnique({
    where: { email: email.toLowerCase() },
  });

  if (!user) {
    Logger.debug(`Magic link requested for non-existent email`);
    return successMessage;
  }

  if (user.isVerified === 0) {
    Logger.debug(`Magic link requested for unverified account (ID: ${user.id})`);
    return successMessage;
  }

  const now = Date.now();
  if (
    user.loginToken &&
    user.loginTokenExpiresAt !== null &&
    user.loginTokenExpiresAt > BigInt(now)
  ) {
    return successMessage;
  }

  const loginToken = randomBytes(32).toString('hex');
  const expiresAt = BigInt(now + LOGIN_MAGIC_LINK_EXPIRY_MS);

  // Claim the expired/empty token slot atomically. Concurrent requests for the
  // same account must not each rotate the token and send another email.
  const claim = await prisma.user.updateMany({
    where: {
      id: user.id,
      OR: [
        { loginToken: null },
        { loginTokenExpiresAt: null },
        { loginTokenExpiresAt: { lte: BigInt(now) } },
      ],
    },
    data: {
      loginToken,
      loginTokenExpiresAt: expiresAt,
    },
  });
  if (claim.count === 0) return successMessage;

  const emailSent = await sendLoginMagicLinkEmail(email, loginToken, connectRequestId);
  if (!emailSent) {
    await prisma.user.updateMany({
      where: { id: user.id, loginToken },
      data: {
        loginToken: null,
        loginTokenExpiresAt: null,
      },
    });
    return successMessage;
  }

  Logger.info(`Magic link login requested (ID: ${user.id})`);
  return successMessage;
};

/**
 * Verify a magic link login token and return a JWT.
 */
export const verifyLoginMagicLink = async (
  token: string,
): Promise<{ token: string; user: { id: number; email: string } }> => {
  const user = await prisma.user.findFirst({
    where: { loginToken: token },
  });

  if (!user) {
    throw new Error('Invalid or expired login link');
  }

  const now = BigInt(Date.now());
  if (user.loginTokenExpiresAt && user.loginTokenExpiresAt < now) {
    await prisma.user.updateMany({
      where: { id: user.id, loginToken: token },
      data: {
        loginToken: null,
        loginTokenExpiresAt: null,
      },
    });
    throw new Error('Invalid or expired login link');
  }

  // Consume the exact token atomically. A concurrent redemption or renewal
  // must not issue a second JWT or clear a replacement token.
  const consume = await prisma.user.updateMany({
    where: {
      id: user.id,
      loginToken: token,
      OR: [{ loginTokenExpiresAt: null }, { loginTokenExpiresAt: { gte: now } }],
    },
    data: {
      loginToken: null,
      loginTokenExpiresAt: null,
      failedLoginAttempts: 0,
      lockedUntil: null,
    },
  });
  if (consume.count !== 1) {
    throw new Error('Invalid or expired login link');
  }

  const tokenVersion = user.tokenVersion ?? 0;
  const jwtToken = jwt.sign(
    { userId: user.id, email: user.email, tokenVersion },
    JWT_SECRET,
  );

  Logger.info(`User logged in via magic link (ID: ${user.id})`);

  return { token: jwtToken, user: { id: user.id, email: user.email } };
};

/**
 * Register a new user via magic link (email-only, no passkey required).
 * Sends a verification email. User can then log in via magic link after verifying.
 */
export const registerWithMagicLink = async (
  email: string,
  termsAcceptedAt?: number,
  connectRequestId?: string,
): Promise<{ message: string }> => {
  const normalizedEmail = email.toLowerCase();

  // Check if email already exists and is verified
  const existingUser = await prisma.user.findUnique({
    where: { email: normalizedEmail },
  });

  if (existingUser?.isVerified === 1) {
    return { message: REGISTRATION_SUCCESS_MESSAGE };
  }

  const verificationToken = randomBytes(32).toString('hex');
  const tokenExpiresAt = BigInt(Date.now() + VERIFICATION_TOKEN_EXPIRY_MS);
  const acceptedAt = termsAcceptedAt !== undefined ? BigInt(termsAcceptedAt) : undefined;

  try {
    // In TEST_MODE with autoVerifyUsers, skip email and auto-verify
    const config = loadConfigFromEnv();

    if (existingUser) {
      if (existingUser.verificationResendCount >= MAX_VERIFICATION_RESEND_COUNT) {
        Logger.warn(`Verification resend cap reached (ID: ${existingUser.id})`);
        return { message: REGISTRATION_SUCCESS_MESSAGE };
      }

      if (!config.testMode?.autoVerifyUsers) {
        // Send email BEFORE updating DB to avoid invalidating the old token on failure
        const emailSent = await sendVerificationEmail(
          normalizedEmail,
          verificationToken,
          connectRequestId,
        );
        if (!emailSent) {
          return { message: REGISTRATION_SUCCESS_MESSAGE };
        }
      }

      // Update the same still-unverified row that was checked above. If another
      // request verified or removed it while the email was in flight, the link
      // is simply left inactive and the response remains neutral.
      const updated = await prisma.user.updateMany({
        where: {
          id: existingUser.id,
          isVerified: 0,
          verificationResendCount: { lt: MAX_VERIFICATION_RESEND_COUNT },
        },
        data: {
          verificationToken,
          verificationTokenExpiresAt: tokenExpiresAt,
          verificationResendCount: { increment: 1 },
          ...(acceptedAt !== undefined && { termsAcceptedAt: acceptedAt }),
        },
      });
      if (updated.count !== 1) return { message: REGISTRATION_SUCCESS_MESSAGE };

      Logger.info(
        `Updated verification token for unverified user (ID: ${existingUser.id})`,
      );
    } else {
      // Create new user (no passkey, no password)
      await prisma.user.create({
        data: {
          email: normalizedEmail,
          passwordHash: null,
          verificationToken,
          verificationTokenExpiresAt: tokenExpiresAt,
          // Never invent an acceptance — see the same guard in passkey.ts. An instance
          // with no legal pages has nothing to accept, and the column is nullable.
          termsAcceptedAt:
            acceptedAt ?? (isConsentRequired(config) ? BigInt(Date.now()) : null),
          // Set explicitly rather than leaning on the column default, so that
          // SUPERSYNC_DEFAULT_STORAGE_QUOTA_BYTES actually reaches new accounts.
          storageQuotaBytes: BigInt(getDefaultStorageQuotaBytes()),
        },
      });

      Logger.info(`Created new magic-link user`);

      if (!config.testMode?.autoVerifyUsers) {
        // Keep the unverified row on delivery failure. Deleting it can race a
        // concurrent registration that has already started using the same row.
        const emailSent = await sendVerificationEmail(
          normalizedEmail,
          verificationToken,
          connectRequestId,
        );
        if (!emailSent) {
          return { message: REGISTRATION_SUCCESS_MESSAGE };
        }
      }
    }

    if (config.testMode?.autoVerifyUsers) {
      await prisma.user.update({
        where: { email: normalizedEmail },
        data: {
          isVerified: 1,
          verificationToken: null,
          verificationTokenExpiresAt: null,
        },
      });
      Logger.info(`[TEST_MODE] Auto-verified magic-link user`);
      return {
        message: 'Registration successful. Your account has been automatically verified.',
      };
    }

    Logger.info(`Magic-link registration initiated`);
    return { message: REGISTRATION_SUCCESS_MESSAGE };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return { message: REGISTRATION_SUCCESS_MESSAGE };
    }
    throw err;
  }
};

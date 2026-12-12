import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { authenticate, getAuthUser } from '../middleware';
import { signAccountToken } from '../auth';
import { generateEnrollmentOptions, verifyEnrollment } from '../passkey';
import { Logger } from '../logger';
import {
  clearSetupCode,
  isSetupCodeValid,
  issueSetupCode,
  SETUP_CODE_TTL_MS,
} from './setup-code';
import {
  ACCOUNT_NAME_PATTERN,
  AccountNameTakenError,
  CreatedAccount,
  createInvite,
  createOwnerAccount,
  getOwnerId,
  INVITE_ID_PATTERN,
  INVITE_TOKEN_PATTERN,
  isAccountNameTaken,
  isInviteValid,
  isOwnerSetupOpen,
  listInvites,
  redeemInvite,
  revokeInvite,
} from './private-install.store';

/**
 * Sign-up on a server without SMTP (#10591), mounted at /api only there:
 * owner setup with the code from the server log, invite links for everyone
 * else. Accounts get a passkey and no email; more devices join through the
 * browser sign-in in src/connect/.
 */

const TERMS_REQUIRED_MESSAGE = 'You must accept the linked legal documents to register';
const ERRORS = {
  name: 'Use 2 to 32 lowercase letters, digits, dots, dashes or underscores, with a letter.',
  setupCode: 'The setup code is wrong or expired. Restart the server for a new one.',
  hasOwner: 'This server already has an owner. Log in instead.',
  invite: 'This invite link is invalid, expired or already used.',
  notOwner: 'Only the owner of this server can manage invites.',
  tooManyInvites: 'Too many open invite links. Revoke one first.',
};

const NameSchema = z.string().trim().toLowerCase().regex(ACCOUNT_NAME_PATTERN);
const CredentialSchema = z.object({}).passthrough();
const SetupOptionsSchema = z.object({ code: z.string().max(64), name: NameSchema });
const SetupVerifySchema = SetupOptionsSchema.extend({ credential: CredentialSchema });
const InviteIdParams = z.object({ id: z.string().regex(INVITE_ID_PATTERN) });

const buildInviteSchemas = (requireConsent: boolean) => {
  const options = z.object({
    invite: z.string().regex(INVITE_TOKEN_PATTERN),
    name: NameSchema,
    termsAccepted: requireConsent
      ? z.literal(true, { message: TERMS_REQUIRED_MESSAGE })
      : z.boolean().optional(),
  });
  return { options, verify: options.extend({ credential: CredentialSchema }) };
};

// Per IP. The setup code has ~59 bits, so this only keeps the log quiet.
const SETUP_LIMIT = { rateLimit: { max: 10, timeWindow: '15 minutes' } };
const INVITE_LIMIT = { rateLimit: { max: 20, timeWindow: '15 minutes' } };
const OWNER_LIMIT = { rateLimit: { max: 30, timeWindow: '15 minutes' } };

const validationError = (issues: z.core.$ZodIssue[]) => {
  const nameIssue = issues.some((issue) => issue.path[0] === 'name');
  const termsIssue = issues.find((issue) => issue.path[0] === 'termsAccepted');
  return {
    error: nameIssue
      ? ERRORS.name
      : termsIssue
        ? TERMS_REQUIRED_MESSAGE
        : 'Validation failed',
  };
};

// Only the passkey module's own messages reach the client.
const ENROLLMENT_ERRORS = new Set([
  'Challenge expired or not found. Please try again.',
  'Passkey verification failed. Please try again.',
  'Passkey verification failed',
]);
const enrollmentError = (err: unknown): string =>
  err instanceof Error && ENROLLMENT_ERRORS.has(err.message)
    ? err.message
    : 'Passkey registration failed. Please try again.';

const signedIn = (account: CreatedAccount) => ({
  token: signAccountToken(account.userId, account.name, account.tokenVersion),
  user: { id: account.userId, email: account.name },
});

/**
 * Prints the setup code while the server has no account. The code is the one
 * secret this server writes to its log, on purpose: whoever can read the log
 * runs the server.
 */
export const announceOwnerSetup = async (publicUrl: string): Promise<void> => {
  if (!(await setupOpen())) {
    const ownerId = await getOwnerId();
    if (ownerId === null) {
      Logger.warn(
        'This server has accounts but no owner, so nobody can create invite links. ' +
          'Make one the owner: node dist/scripts/set-owner.js --id <account id>',
      );
    } else {
      Logger.info(`Owner account: ID ${ownerId}`);
    }
    return;
  }
  const code = issueSetupCode();
  const minutes = SETUP_CODE_TTL_MS / 60000;
  Logger.warn(
    [
      '',
      '==================================================================',
      ' OWNER SETUP: this server has no account yet and sends no email.',
      ` Open ${publicUrl}/ and enter this one-time setup code:`,
      '',
      `     ${code}`,
      '',
      ` SECRET. Valid for ${minutes} minutes, once. Restart for a new code.`,
      '==================================================================',
      '',
    ].join('\n'),
  );
};

/** Setup is open while no account exists; once closed, the code is dead. */
const setupOpen = async (): Promise<boolean> => {
  const open = await isOwnerSetupOpen();
  if (!open) clearSetupCode();
  return open;
};

// Wrong codes are logged at most once per window, as a count: one line per
// attempt would let a guesser push the code out of a rotated `docker logs`.
export const FAILED_SETUP_LOG_WINDOW_MS = 10 * 60 * 1000;
const createFailedSetupLog = (): (() => void) => {
  let attempts = 0;
  let loggedAt: number | null = null;
  return () => {
    const now = Date.now();
    attempts++;
    if (loggedAt !== null && now - loggedAt < FAILED_SETUP_LOG_WINDOW_MS) return;
    Logger.warn(
      `Owner setup refused: wrong or expired setup code ` +
        `(${attempts} attempt(s) since the last report)`,
    );
    attempts = 0;
    loggedAt = now;
  };
};

export interface PrivateInstallRoutesOptions {
  publicUrl: string;
  requireTermsConsent: boolean;
}

export const privateInstallRoutes = async (
  fastify: FastifyInstance,
  opts: PrivateInstallRoutesOptions,
): Promise<void> => {
  const InviteSchemas = buildInviteSchemas(opts.requireTermsConsent);
  const noteFailedSetupAttempt = createFailedSetupLog();

  fastify.addHook('onRequest', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
  });

  fastify.get('/setup/status', async () => ({
    setupRequired: await setupOpen(),
  }));

  fastify.post('/setup/passkey/options', { config: SETUP_LIMIT }, async (req, reply) => {
    const body = SetupOptionsSchema.safeParse(req.body);
    if (!body.success) return reply.code(400).send(validationError(body.error.issues));
    if (!(await setupOpen())) return reply.code(409).send({ error: ERRORS.hasOwner });
    if (!isSetupCodeValid(body.data.code)) {
      noteFailedSetupAttempt();
      return reply.code(403).send({ error: ERRORS.setupCode });
    }
    return reply.send(await generateEnrollmentOptions('owner-setup', body.data.name));
  });

  fastify.post('/setup/passkey/verify', { config: SETUP_LIMIT }, async (req, reply) => {
    const body = SetupVerifySchema.safeParse(req.body);
    if (!body.success) return reply.code(400).send(validationError(body.error.issues));
    if (!(await setupOpen())) return reply.code(409).send({ error: ERRORS.hasOwner });
    if (!isSetupCodeValid(body.data.code)) {
      noteFailedSetupAttempt();
      return reply.code(403).send({ error: ERRORS.setupCode });
    }
    let passkey;
    try {
      passkey = await verifyEnrollment(
        'owner-setup',
        body.data.name,
        body.data.credential as unknown as RegistrationResponseJSON,
      );
    } catch (err) {
      return reply.code(400).send({ error: enrollmentError(err) });
    }
    const owner = await createOwnerAccount(body.data.name, passkey);
    clearSetupCode();
    if (!owner) return reply.code(409).send({ error: ERRORS.hasOwner });
    Logger.info(`Owner account created (ID: ${owner.userId})`);
    return reply.code(201).send(signedIn(owner));
  });

  fastify.post(
    '/invites/passkey/options',
    { config: INVITE_LIMIT },
    async (req, reply) => {
      const body = InviteSchemas.options.safeParse(req.body);
      if (!body.success) return reply.code(400).send(validationError(body.error.issues));
      if (!(await isInviteValid(body.data.invite))) {
        return reply.code(404).send({ error: ERRORS.invite });
      }
      // Only someone holding an invite learns whether a name exists.
      if (await isAccountNameTaken(body.data.name)) {
        return reply.code(409).send({ error: new AccountNameTakenError().message });
      }
      return reply.send(await generateEnrollmentOptions('invite', body.data.name));
    },
  );

  fastify.post(
    '/invites/passkey/verify',
    { config: INVITE_LIMIT },
    async (req, reply) => {
      const body = InviteSchemas.verify.safeParse(req.body);
      if (!body.success) return reply.code(400).send(validationError(body.error.issues));
      let passkey;
      try {
        passkey = await verifyEnrollment(
          'invite',
          body.data.name,
          body.data.credential as unknown as RegistrationResponseJSON,
        );
      } catch (err) {
        return reply.code(400).send({ error: enrollmentError(err) });
      }
      try {
        const account = await redeemInvite(
          body.data.invite,
          body.data.name,
          passkey,
          body.data.termsAccepted ? Date.now() : null,
        );
        if (!account) return reply.code(404).send({ error: ERRORS.invite });
        Logger.info(`Account created from invite (ID: ${account.userId})`);
        return reply.code(201).send(signedIn(account));
      } catch (err) {
        if (err instanceof AccountNameTakenError) {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }
    },
  );

  const requireOwner = async (userId: number): Promise<boolean> =>
    (await getOwnerId()) === userId;

  fastify.post(
    '/invites',
    { preHandler: authenticate, config: OWNER_LIMIT },
    async (req, reply) => {
      const { userId } = getAuthUser(req);
      if (!(await requireOwner(userId))) {
        return reply.code(403).send({ error: ERRORS.notOwner });
      }
      const invite = await createInvite(userId);
      if (!invite) return reply.code(409).send({ error: ERRORS.tooManyInvites });
      Logger.info(`Invite created (ID: ${invite.id}, owner: ${userId})`);
      return reply.code(201).send({
        id: invite.id,
        // A fragment never reaches a server log or a Referer header.
        url: `${opts.publicUrl}/#invite=${invite.token}`,
        expiresAt: invite.expiresAt,
      });
    },
  );

  fastify.get(
    '/invites',
    { preHandler: authenticate, config: OWNER_LIMIT },
    async (req, reply) => {
      const { userId } = getAuthUser(req);
      if (!(await requireOwner(userId))) {
        return reply.code(403).send({ error: ERRORS.notOwner });
      }
      return reply.send({ invites: await listInvites(userId) });
    },
  );

  fastify.delete(
    '/invites/:id',
    { preHandler: authenticate, config: OWNER_LIMIT },
    async (req, reply) => {
      const { userId } = getAuthUser(req);
      if (!(await requireOwner(userId))) {
        return reply.code(403).send({ error: ERRORS.notOwner });
      }
      const params = InviteIdParams.safeParse(req.params);
      const revoked = params.success && (await revokeInvite(userId, params.data.id));
      return revoked
        ? reply.send({ ok: true })
        : reply.code(404).send({ error: ERRORS.invite });
    },
  );
};

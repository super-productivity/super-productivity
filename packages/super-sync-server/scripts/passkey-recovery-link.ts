/**
 * passkey-recovery-link.ts — operator path for a lost passkey on a server
 * without SMTP (#10591). Prints the link the "Lost your passkey?" email would
 * carry: it opens the normal /recover-passkey page, which replaces the
 * account's passkeys and signs out every device. Valid for 1 hour, once.
 *
 *   npm run passkey-recovery-link -- <name|email|id>             (source checkout)
 *   node dist/scripts/passkey-recovery-link.js <name|email|id>   (Docker image)
 *
 * The link is a credential for the account: give it only to its owner, over a
 * channel you trust. It goes to stdout only, never to the server log.
 */
import 'dotenv/config';
import { randomBytes } from 'crypto';
import { prisma, disconnectDb } from '../src/db';
import { loadConfigFromEnv } from '../src/config';

const RECOVERY_LINK_TTL_MS = 60 * 60 * 1000;

const findUser = async (arg: string): Promise<{ id: number } | null> => {
  const asId = Number(arg);
  if (Number.isInteger(asId) && asId > 0) {
    const byId = await prisma.user.findUnique({
      where: { id: asId },
      select: { id: true },
    });
    if (byId) return byId;
  }
  return prisma.user.findUnique({
    where: { email: arg.trim().toLowerCase() },
    select: { id: true },
  });
};

const main = async (): Promise<void> => {
  const arg = process.argv[2];
  if (!arg || arg === '--help' || arg === '-h') {
    console.error('Usage: npm run passkey-recovery-link -- <name|email|id>');
    process.exit(arg ? 0 : 1);
  }
  const { publicUrl } = loadConfigFromEnv();
  try {
    const user = await findUser(arg);
    if (!user) {
      console.error(`No account found for "${arg}".`);
      process.exitCode = 1;
      return;
    }
    const token = randomBytes(32).toString('hex');
    const updated = await prisma.user.updateMany({
      where: { id: user.id, isVerified: 1 },
      data: {
        passkeyRecoveryToken: token,
        passkeyRecoveryTokenExpiresAt: BigInt(Date.now() + RECOVERY_LINK_TTL_MS),
      },
    });
    if (updated.count !== 1) {
      console.error('That account is not verified, so it has nothing to recover.');
      process.exitCode = 1;
      return;
    }
    console.log(`Passkey recovery link for account ${user.id} (valid 1 hour, once):`);
    console.log(`${publicUrl}/recover-passkey?token=${token}`);
  } finally {
    await disconnectDb();
  }
};

main().catch((err) => {
  console.error('Failed to create a recovery link:', err);
  process.exit(1);
});

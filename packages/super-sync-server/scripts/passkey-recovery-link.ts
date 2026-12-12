/**
 * passkey-recovery-link.ts — operator path for a lost passkey on a server
 * without SMTP (#10591). Prints the link the "Lost your passkey?" email would
 * carry: it opens the normal /recover-passkey page, which replaces the
 * account's passkeys and signs out every device. Valid for 1 hour, once.
 *
 *   npm run passkey-recovery-link -- <name|email>             (source checkout)
 *   node dist/scripts/passkey-recovery-link.js <name|email>   (Docker image)
 *   ... --id <id> instead of a name looks the account up by id
 *
 * The link is a credential for the account: give it only to its owner, over a
 * channel you trust. It goes to stdout only, never to the server log.
 */
import 'dotenv/config';
import { randomBytes } from 'crypto';
import { prisma, disconnectDb } from '../src/db';
import { loadConfigFromEnv } from '../src/config';
import { parseUserIdArg } from '../src/util/operator-scripts';

const RECOVERY_LINK_TTL_MS = 60 * 60 * 1000;

// By name or email; by id only with --id, so a name never resolves to another
// account's id.
const findUser = async (
  args: string[],
): Promise<{ id: number; email: string } | null> => {
  const select = { id: true, email: true };
  if (args[0] === '--id') {
    const id = parseUserIdArg(args[1]);
    if (id === null) return null;
    return prisma.user.findUnique({ where: { id }, select });
  }
  return prisma.user.findUnique({
    where: { email: args[0].trim().toLowerCase() },
    select,
  });
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const arg = args[0];
  if (!arg || arg === '--help' || arg === '-h') {
    console.error('Usage: npm run passkey-recovery-link -- <name|email> | --id <id>');
    process.exit(arg ? 0 : 1);
  }
  const { publicUrl } = loadConfigFromEnv();
  try {
    const user = await findUser(args);
    if (!user) {
      console.error(`No account found for "${args.join(' ')}".`);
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
    // The operator checks this is the person asking before handing it over.
    console.log(
      `Passkey recovery link for "${user.email}" (id ${user.id}), valid 1 hour, once:`,
    );
    console.log(`${publicUrl}/recover-passkey?token=${token}`);
  } finally {
    await disconnectDb();
  }
};

main().catch((err) => {
  console.error('Failed to create a recovery link:', err);
  process.exit(1);
});

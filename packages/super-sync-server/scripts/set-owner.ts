/**
 * set-owner.ts — make an account the owner of a server without SMTP (#10591).
 * The owner creates invite links. Nobody is promoted when the owner account is
 * deleted; the server stays ownerless until the operator runs this.
 * Open invite links of an earlier owner stop working.
 *
 *   npm run set-owner -- --id <account id>               (source checkout)
 *   node dist/scripts/set-owner.js --id <account id>     (Docker image)
 *
 * Takes the id, not a name, so the operator picks the account deliberately
 * (`SELECT id, email FROM users WHERE is_verified = 1`).
 */
import 'dotenv/config';
import { prisma, disconnectDb } from '../src/db';
import { setOwner } from '../src/private-install/private-install.store';
import { parseUserIdArg } from '../src/util/operator-scripts';

const main = async (): Promise<void> => {
  const [flag, value] = process.argv.slice(2);
  const id = flag === '--id' ? parseUserIdArg(value) : null;
  if (id === null) {
    console.error('Usage: npm run set-owner -- --id <account id>');
    process.exit(1);
  }
  try {
    if (!(await setOwner(id))) {
      console.error(`No verified account with id ${id}.`);
      process.exitCode = 1;
      return;
    }
    const user = await prisma.user.findUnique({
      where: { id },
      select: { email: true },
    });
    console.log(`Account "${user?.email}" (id ${id}) is now the owner.`);
  } finally {
    await disconnectDb();
  }
};

main().catch((err) => {
  console.error('Failed to set the owner:', err);
  process.exit(1);
});

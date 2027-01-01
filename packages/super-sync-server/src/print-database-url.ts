/**
 * Prints DATABASE_URL with the DATABASE_PASSWORD_FILE password inserted, for the
 * image's start command: `scripts/migrate-deploy.sh` runs before the server and
 * needs the full URL in its environment. Prints nothing else to stdout.
 */
import { ensureDatabasePassword } from './runtime-secrets';

try {
  const env = { ...process.env };
  ensureDatabasePassword(env);
  process.stdout.write(env.DATABASE_URL ?? '');
} catch (err) {
  process.stderr.write(
    `Could not resolve DATABASE_URL: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
}

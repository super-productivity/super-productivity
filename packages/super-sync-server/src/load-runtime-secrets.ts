/**
 * Side-effect module: fills in self-provided secrets before anything reads them.
 *
 * index.ts imports this right after dotenv and before the server, because auth.ts
 * reads JWT_SECRET at module load and Prisma reads DATABASE_URL when it connects.
 * See runtime-secrets.ts. Never log the secret values themselves.
 */
import { Logger } from './logger';
import {
  ensureDatabasePassword,
  ensureJwtSecret,
  resolveDataDir,
} from './runtime-secrets';

try {
  const jwt = ensureJwtSecret(process.env, resolveDataDir(process.env, process.cwd()));
  if (jwt.source === 'generated') {
    Logger.info(`Generated a new JWT secret and stored it in ${jwt.filePath}`);
  } else if (jwt.source === 'file') {
    Logger.info(`Using the JWT secret stored in ${jwt.filePath}`);
  }
  ensureDatabasePassword(process.env);
} catch (err) {
  Logger.error(
    `❌ Could not load secrets: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}

import { PrismaClient } from '@prisma/client';
import { ensureDatabasePassword } from './runtime-secrets';

// DATABASE_PASSWORD_FILE (self-host stack): give every client of this module,
// including admin scripts started with `docker compose exec`, the full URL.
// A no-op without it, and when DATABASE_URL already carries a password.
ensureDatabasePassword(process.env);

// Initialize Prisma Client
// Log queries in development for debugging
export const prisma = new PrismaClient({
  log:
    process.env.NODE_ENV === 'development'
      ? ['query', 'info', 'warn', 'error']
      : ['error'],
});

// Re-export types for convenience
export type { User, Operation, UserSyncState, SyncDevice } from '@prisma/client';

// Helper to disconnect on shutdown
export const disconnectDb = async (): Promise<void> => {
  await prisma.$disconnect();
};

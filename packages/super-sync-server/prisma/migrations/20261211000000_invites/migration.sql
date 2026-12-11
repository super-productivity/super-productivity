-- Servers without SMTP (#10591): the stored owner flag and invite links.
-- ADD COLUMN with a constant default is metadata-only (PostgreSQL >= 11), but it
-- and the foreign key still need a lock on "users": bound the wait so a busy
-- table fails the deploy fast instead of queueing every login behind it.
-- A timeout is not retried automatically (migrate-deploy.sh retries only the
-- ALTER INDEX shape): run `prisma migrate resolve --rolled-back
-- 20261211000000_invites` and deploy again at a quieter time.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "users" ADD COLUMN "is_owner" BOOLEAN NOT NULL DEFAULT false;

-- Only the SHA-256 of an invite token is stored; redeeming or revoking deletes the row.
CREATE TABLE "invites" (
  "id" TEXT PRIMARY KEY,
  "token_hash" TEXT NOT NULL,
  "created_by" INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL
);
CREATE UNIQUE INDEX "invites_token_hash_key" ON "invites"("token_hash");
CREATE INDEX "invites_created_by_idx" ON "invites"("created_by");

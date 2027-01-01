-- Servers without SMTP (#10591): the owner and invite links. Nothing here alters
-- "users": both new tables only reference it, and a foreign key needs SHARE ROW
-- EXCLUSIVE on "users", which never blocks reads. The timeout still bounds the
-- wait behind open writers; a timeout is not retried automatically
-- (migrate-deploy.sh retries only the ALTER INDEX shape): run `prisma migrate
-- resolve --rolled-back 20261211000000_invites` and deploy again.
SET LOCAL lock_timeout = '5s';

-- At most one row: the primary key can only ever be true.
CREATE TABLE "install_owner" (
  "singleton" BOOLEAN PRIMARY KEY DEFAULT true CHECK ("singleton"),
  "user_id" INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "install_owner_user_id_key" ON "install_owner"("user_id");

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

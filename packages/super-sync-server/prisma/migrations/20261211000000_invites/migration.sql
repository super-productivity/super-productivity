-- Invite links on servers without SMTP (#10591). Only the SHA-256 of the
-- token is stored; redeeming or revoking deletes the row.
CREATE TABLE "invites" (
  "id" TEXT PRIMARY KEY,
  "token_hash" TEXT NOT NULL,
  "created_by" INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "created_at" BIGINT NOT NULL,
  "expires_at" BIGINT NOT NULL
);
CREATE UNIQUE INDEX "invites_token_hash_key" ON "invites"("token_hash");
CREATE INDEX "invites_created_by_idx" ON "invites"("created_by");

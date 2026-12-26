-- Field sync trial (docs/plans/2026-12-26-field-sync-trial.md). The tables stay empty
-- unless FIELD_SYNC_ENABLED=true. A foreign key needs SHARE ROW EXCLUSIVE on "users",
-- which never blocks reads.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "field_accounts" (
  "user_id" INTEGER PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "head" BIGINT NOT NULL DEFAULT 0,
  "life" TEXT NOT NULL,
  "bytes" BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE "field_rows" (
  "user_id" INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "id" TEXT NOT NULL,
  "version" BIGINT NOT NULL,
  "blob" BYTEA NOT NULL,
  PRIMARY KEY ("user_id", "id")
);
CREATE INDEX "field_rows_user_id_version_idx" ON "field_rows"("user_id", "version");

CREATE TABLE "field_marks" (
  "user_id" INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" BIGINT NOT NULL,
  "mark" TEXT NOT NULL,
  PRIMARY KEY ("user_id", "version")
);

CREATE TABLE "field_next_rows" (
  "user_id" INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "id" TEXT NOT NULL,
  "life" TEXT NOT NULL,
  "place" INTEGER NOT NULL,
  "blob" BYTEA NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("user_id", "id")
);

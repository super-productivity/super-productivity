-- What a connection may do: NULL = add tasks only, as before. 'read' or 'change' otherwise.
ALTER TABLE "capture_grants" ADD COLUMN "access" TEXT;
-- The key of the copy, locked with the connection's own access and refresh token.
ALTER TABLE "capture_grants" ADD COLUMN "key_by_access" TEXT;
ALTER TABLE "capture_grants" ADD COLUMN "key_by_refresh" TEXT;
ALTER TABLE "capture_connect_codes" ADD COLUMN "access" TEXT;
ALTER TABLE "capture_auth" ADD COLUMN "access" TEXT;
-- Locked with the one-time authorization code, for the minute until it is exchanged.
ALTER TABLE "capture_auth" ADD COLUMN "locked_key" TEXT;

-- The locked copy of one account's tasks.
CREATE TABLE "assistant_copies" (
    "user_id" INTEGER NOT NULL,
    "key_id" TEXT NOT NULL,
    -- Later parts belong to this one full copy.
    "base" TEXT,
    "parts" INTEGER NOT NULL DEFAULT 0,
    -- The place in the account's operations up to which the copy has everything.
    "seq" INTEGER NOT NULL DEFAULT 0,
    -- Ids of operations beyond `seq` that are in the copy, too.
    "included" TEXT[] NOT NULL DEFAULT '{}',
    -- Those of them that its device had not uploaded yet.
    "pending" TEXT[] NOT NULL DEFAULT '{}',
    -- Operations of another device that an earlier copy had and this one lacks, and how long
    -- they are waited for: some never arrive.
    "awaited" TEXT[] NOT NULL DEFAULT '{}',
    "awaited_until" BIGINT NOT NULL DEFAULT 0,
    "device_id" TEXT,
    "copied_at" BIGINT,
    -- Which archives the copy belongs to.
    "prints" TEXT NOT NULL DEFAULT '{}',
    -- The device that carries out what is waiting.
    "lease_device_id" TEXT,
    "lease_until" BIGINT,
    CONSTRAINT "assistant_copies_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "assistant_copies_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "assistant_copy_parts" (
    "user_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "locked" TEXT NOT NULL,
    CONSTRAINT "assistant_copy_parts_pkey" PRIMARY KEY ("user_id", "name"),
    CONSTRAINT "assistant_copy_parts_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- What assistants asked for, in order, and what came of it.
CREATE TABLE "assistant_requests" (
    "position" BIGSERIAL NOT NULL,
    "id" TEXT NOT NULL,
    "user_id" INTEGER NOT NULL,
    "grant_id" TEXT NOT NULL,
    "locked" TEXT NOT NULL,
    -- Keyed print of the call, to notice one that is sent again.
    "call_print" TEXT NOT NULL,
    "created_at" BIGINT NOT NULL,
    "taken" INTEGER NOT NULL DEFAULT 0,
    "device_id" TEXT,
    "result" TEXT,
    "done_at" BIGINT,
    "is_heard" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "assistant_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "assistant_requests_user_id_fkey" FOREIGN KEY ("user_id")
      REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "assistant_requests_user_id_position_idx" ON "assistant_requests"("user_id", "position");

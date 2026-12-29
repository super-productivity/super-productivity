-- The move to field sync. Adding a nullable column and one with a constant default
-- rewrites nothing; both stay as they are unless FIELD_SYNC_MOVE_FROM is set.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "user_sync_state" ADD COLUMN "moved_at" BIGINT,
  ADD COLUMN "is_going_back" BOOLEAN NOT NULL DEFAULT false;

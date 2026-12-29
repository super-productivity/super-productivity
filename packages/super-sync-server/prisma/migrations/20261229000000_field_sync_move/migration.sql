-- The move to field sync. Adding a nullable column and one with a constant default
-- rewrites nothing; both stay as they are unless FIELD_SYNC_MOVE_FROM is set. A stop halfway:
--   FIELD_SYNC_MOVE_PERCENT=0                                       nobody else moves
--   UPDATE user_sync_state SET is_going_back = true
--     WHERE moved_seq IS NOT NULL;                                  who has moved goes back
SET LOCAL lock_timeout = '5s';

ALTER TABLE "user_sync_state" ADD COLUMN "moved_seq" INTEGER,
  ADD COLUMN "is_going_back" BOOLEAN NOT NULL DEFAULT false;

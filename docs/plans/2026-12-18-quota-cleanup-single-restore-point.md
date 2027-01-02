# Quota cleanup with a single restore point

Status: implemented (`freeStorageForUpload`, storage-quota.service.ts). Measured 2026-12-18.

## Problem

Production, 2026-12-18: an account at 85.7 of 100 MB with 92k ops and exactly
one restore point (a causal `REPAIR`) got `413 STORAGE_QUOTA_EXCEEDED` on every
upload. `freeStorageForUpload` stopped as soon as one restore point was left,
so it never reached the single-restore-point branch that
`deleteOldestRestorePointAndOps` already had ("delete all ops before it, keep
it"). The only way out was the client's clean-slate "Free up space".

One way into this state, reproduced in the E2E: setup uploads a `SYNC_IMPORT`,
history builds up, then a REPAIR lands on top. The first cleanup deletes only
the import and everything before it. That leaves the REPAIR as the only restore
point, with the whole history still before it, and the old guard stopped there.

## Change

With one restore point left, the cleanup loop now deletes the ops before it
(once; a second pass deletes nothing and the loop stops). It still never
deletes the restore point itself or anything after it. `deletedRestorePoints`
no longer counts that step.

## Safety argument

A causal restore point (`SYNC_IMPORT`, `BACKUP_IMPORT`, or `REPAIR` with
`repair_base_server_seq`, see `CAUSAL_FULL_STATE_OPERATION_WHERE`) is a full
state that already contains every op before it. Legacy `REPAIR`s without a
base never match, so they never authorize deletion.

- **Clients behind it** (`sinceSeq` below the restore point):
  `getOpsSinceWithSeq` moves them to the restore point
  (`effectiveSinceSeq = restorePointSeq - 1`). Gap detection compares the
  lowest kept op with that moved cursor, so no gap is reported. The client
  gets the full state, then the ops after it. Test: "moves a device behind it
  to the REPAIR without a gap once the whole prefix is pruned".
- **Restore and replay**: the restore point becomes the lowest kept row. That
  is the shape `_resolveExpectedFirstSeq` (op-replay.ts) needs for replay
  without a prefix. The two-or-more-restore-points path can leave a plain
  delta as the lowest row; when cleanup reaches this step, it removes that.
- **Same end state as retention, sooner**: the daily old-ops sweep deletes
  this prefix once all of it is older than `RETENTION_DAYS` (45). Quota
  cleanup deletes it regardless of age, including ops uploaded minutes before
  the `REPAIR`, and only for accounts over quota.
- **Snapshot vector clock**: restore points uploaded after the 2026-05-13
  migration carry a stored merged clock, so deletion does not change it.
  Older ones fall back to aggregating clocks up to the restore point, which
  after deletion covers only the restore point itself. That path is already
  documented as safe (`_computeSnapshotVectorClock`: consumers only merge
  upward, and later ops bring their own clocks).
- **Cached plaintext snapshot**: cleared when it points into the deleted
  range (existing code in `deleteOldestRestorePointAndOps`).
- **`latest_full_state_seq`**: unaffected, because the restore point it can
  name is kept.

### What is lost

While the prefix of a causal `REPAIR` is kept, a device that synced before
and is behind the `REPAIR` gets those ops (`keepsRepairPrefix`). It can then
keep its unsynced edits and skip the `REPAIR`. Once the prefix is gone:

- **v20.3.0 and later** (#12249): if that device has unsynced edits, the
  client asks the user which side to keep. The user sees the choice, so
  nothing is lost without notice.
- **Before v20.3.0** (#12203): the device silently skips the `REPAIR` and
  misses the remote prefix edits. Released clients already have this
  exposure after 45 days. The change adds no new kind of failure, but it
  widens who is exposed: a device only hours behind the `REPAIR` loses the
  protection, not just one away for 45 days. This applies only to over-quota
  accounts whose single restore point is a causal `REPAIR`. The same cohort
  also uploads without a conflict check against the deleted ops: conflict
  detection compares with the entity's newest kept op (`conflict.ts`) and
  finds none. Newer clients download the `REPAIR` and ask before they upload.
- **`SYNC_IMPORT` / `BACKUP_IMPORT`**: nothing is lost. Clients skip past
  imports by design.

The alternative is worse: while over quota, every upload from every device
fails, so unsynced edits pile up on every device.

## Limits: it frees only what lies before the restore point

The cleanup frees only ops older than the single restore point. If the
account's 92k ops come mostly after its `REPAIR`, it frees almost nothing.
The 45-day sweep makes this likely for any `REPAIR` older than about 45 days,
because the sweep has already deleted that prefix. The change helps most when
the only restore point is recent (for example a fresh validation `REPAIR`)
and the old history is still kept. To check the reported account (read-only,
via `supersync-ops`):

```sql
SELECT server_seq, op_type, to_timestamp(received_at / 1000) AS received
FROM operations
WHERE user_id = $1
  AND (op_type IN ('SYNC_IMPORT', 'BACKUP_IMPORT')
       OR (op_type = 'REPAIR' AND repair_base_server_seq IS NOT NULL));

SELECT count(*) FILTER (WHERE server_seq < $2) AS ops_before,
       sum(payload_bytes) FILTER (WHERE server_seq < $2) AS bytes_before,
       count(*) FILTER (WHERE server_seq > $2) AS ops_after
FROM operations WHERE user_id = $1;   -- $2 = the restore point's server_seq
```

## Server-made snapshot: not possible

Under mandatory end-to-end encryption (E2EE) the server cannot read payloads,
so it cannot build a full state (`checkpoint-gate.ts`, #9962). Only a client
can create a new restore point. History after the last restore point can only
shrink when a client uploads a snapshot. Today that happens through "Free up
space", which PR #12583 makes work again. The lasting fix for accounts that
fill up after their last restore point is client-side: a client that gets a
413 with nothing left to clean uploads a snapshot automatically. That needs
the checkpoint-compatibility design #9962 calls for, so it is out of scope
here.

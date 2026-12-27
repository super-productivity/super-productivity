-- What clashes on real devices, from data the server already has. Read-only, prints totals only.
-- clash-answer.mjs turns the output into the estimate; real-clashes.md explains it.
--
-- Two signs of a clash:
--   a gap: a device numbers its own changes, and a number is missing. The device gave that change up.
--   a settled row: "[X] LWW Update". The device that settled a clash sent what it kept of its own.
-- Rows that a device uploaded together (within 10 seconds) are one "return".
--
-- Reads the last 28 days of 600 accounts with two or more devices through the index
-- operations_user_id_received_at_server_seq_idx, one account at a time.
SET statement_timeout = '60s';
WITH span AS (
  SELECT (extract(epoch FROM now()) * 1000)::bigint - 28 * 86400000::bigint AS since
), active AS (
  SELECT d.user_id FROM sync_devices d, span WHERE d.last_seen_at >= span.since
  GROUP BY d.user_id HAVING count(*) > 1
), picked AS (
  SELECT user_id FROM active ORDER BY md5(user_id::text) LIMIT 600
), ops AS MATERIALIZED (
  SELECT p.user_id, o.*
  FROM picked p, span, LATERAL (
    SELECT x.client_id, x.server_seq, x.op_type, x.entity_type, x.received_at,
           x.received_at / 86400000 AS day,
           (x.vector_clock ->> x.client_id)::bigint AS n,
           CASE WHEN x.action_type NOT LIKE '%] LWW Update' THEN NULL
                WHEN x.entity_type = 'TASK' AND x.entity_id LIKE 'rpt\_%' THEN 'repeat'
                WHEN x.entity_type = 'TASK' THEN 'task'
                WHEN x.entity_type IN ('TASK_REPEAT_CFG', 'TIME_TRACKING') THEN 'house'
                WHEN x.entity_type = 'TAG' AND x.entity_id = 'TODAY' THEN 'house'
                WHEN x.entity_type IN ('SIMPLE_COUNTER', 'NOTE') THEN 'house'
                ELSE 'other' END AS settled,
           x.op_type IN ('SYNC_IMPORT', 'BACKUP_IMPORT', 'REPAIR') AS is_full
    FROM operations x
    WHERE x.user_id = p.user_id AND x.received_at >= span.since
    OFFSET 0 -- keeps Postgres on the index, one account at a time. Without it, it may read the whole table
  ) o
), stepped AS (
  SELECT *, received_at - lag(received_at) OVER sent > 10000 AS is_new,
         n - max(n) OVER (PARTITION BY user_id, client_id ORDER BY n, server_seq
                          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) - 1 AS gap
  FROM ops WINDOW sent AS (PARTITION BY user_id, client_id ORDER BY server_seq)
), returned AS (
  SELECT *, count(*) FILTER (WHERE is_new) OVER (PARTITION BY user_id, client_id ORDER BY server_seq) AS batch
  FROM stepped
)
SELECT count(*), sum(greatest(gap, 0)), count(settled) FROM returned;

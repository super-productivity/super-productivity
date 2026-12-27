-- What clashes on real devices, from data the server already has. Read-only, prints totals only.
-- clash-answer.mjs turns the output into an estimate, real-clashes.md explains it.
--
-- Two signs of a clash:
--   missing: a device numbers its own changes. A missing number is a change that it gave up.
--   settled: "[X] LWW Update". The device that settled a clash sent what it kept of its own.
-- What a device uploaded within 10 seconds is one return. A return with a sign is a clash.
-- "Not covered" are clashes of a kind that the simulated days don't have.
--
-- Reads 28 days of 400 accounts with two or more devices through the index
-- operations_user_id_received_at_server_seq_idx, one account at a time.
-- If it stops itself after 60 seconds, change LIMIT 400 to LIMIT 100: fewer accounts, a wider range.
SET statement_timeout = '60s';
WITH span AS (
  SELECT (extract(epoch FROM now()) * 1000)::bigint - 28 * 86400000::bigint AS since
), active AS (
  SELECT d.user_id FROM sync_devices d, span WHERE d.last_seen_at >= span.since
  GROUP BY d.user_id HAVING count(*) > 1
), picked AS (
  SELECT user_id FROM active ORDER BY md5(user_id::text) LIMIT 400
), ops AS MATERIALIZED (
  SELECT p.user_id, o.*
  FROM picked p, span, LATERAL (
    SELECT x.client_id, x.server_seq, x.action_type, x.entity_type, x.entity_id, x.received_at,
           (x.vector_clock ->> x.client_id)::bigint AS n,
           x.op_type IN ('SYNC_IMPORT', 'BACKUP_IMPORT', 'REPAIR') AS is_full,
           CASE WHEN x.action_type NOT LIKE '%] LWW Update' THEN NULL
                WHEN x.entity_type = 'TASK' AND x.entity_id LIKE 'rpt\_%' THEN 'repeat'
                WHEN x.entity_type = 'TASK' THEN 'task'
                WHEN x.entity_type IN ('TASK_REPEAT_CFG', 'TIME_TRACKING', 'SIMPLE_COUNTER', 'NOTE')
                  OR (x.entity_type = 'TAG' AND x.entity_id = 'TODAY') THEN 'other'
                ELSE 'new' END AS settled
    FROM operations x
    WHERE x.user_id = p.user_id AND x.received_at >= span.since
    OFFSET 0 -- keeps Postgres on the index, one account at a time. Without it, it may read the whole table
  ) o
), numbered AS (
  SELECT *, sum(is_full::int) OVER (PARTITION BY user_id ORDER BY server_seq) AS fulls,
         n - 1 - max(n) OVER (PARTITION BY user_id, client_id ORDER BY n, server_seq
                              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS gap
  FROM ops
), stepped AS (
  SELECT *, coalesce(received_at - lag(received_at) OVER sent > 10000, true) AS is_new,
         fulls <> lag(fulls) OVER sent AS after_full
  FROM numbered WINDOW sent AS (PARTITION BY user_id, client_id ORDER BY server_seq)
), sent AS (
  SELECT *, sum(is_new::int) OVER (PARTITION BY user_id, client_id ORDER BY server_seq) AS batch FROM stepped
), returned AS (
  SELECT user_id, client_id, min(received_at) / 86400000 AS day,
         count(DISTINCT entity_id) FILTER (WHERE settled = 'task') AS tasks,
         count(DISTINCT entity_id) FILTER (WHERE settled = 'repeat') AS repeats,
         count(*) FILTER (WHERE settled = 'other') AS others,
         count(*) FILTER (WHERE settled = 'new') AS news,
         coalesce(sum(gap) FILTER (WHERE gap > 0), 0) AS missing,
         coalesce(bool_or(after_full AND gap > 0), false) AS is_import
  FROM sent GROUP BY user_id, client_id, batch
), judged AS (
  SELECT *, tasks + repeats + others + news + missing > 0 AS is_clash,
         is_import OR missing > 100 OR (news > 0 AND tasks + repeats + others = 0) AS is_new
  FROM returned
), days AS (
  SELECT user_id, day, count(DISTINCT client_id) AS writers, bool_or(is_clash) AS has_clash,
         coalesce(sum(tasks) FILTER (WHERE NOT is_new), 0) AS tasks,
         coalesce(sum(repeats) FILTER (WHERE NOT is_new), 0) AS repeats,
         coalesce(sum(missing) FILTER (WHERE NOT is_new), 0) AS missing
  FROM judged GROUP BY user_id, day
), shared AS (
  SELECT *, least(tasks, 3) AS t,
         CASE WHEN missing = 0 THEN 0 WHEN missing < 4 THEN 1 WHEN missing < 11 THEN 4
              WHEN missing < 31 THEN 11 ELSE 31 END AS m
  FROM days WHERE writers > 1 OR has_clash
), cells AS (
  SELECT t, m, count(DISTINCT user_id) AS accounts FROM shared GROUP BY t, m
), sorted AS (
  -- Groups of fewer than 10 accounts are printed together, with the next bigger one, so nobody can work them out.
  SELECT s.user_id, s.tasks, s.repeats, s.missing,
         CASE WHEN c.accounts >= 10 AND (c.accounts, c.t, c.m) > (
                SELECT accounts, t, m FROM cells WHERE accounts >= 10 ORDER BY accounts, t, m LIMIT 1)
              THEN 't' || t || ' m' || m ELSE 'the rest' END AS cell
  FROM shared s JOIN cells c USING (t, m)
), partners AS (
  SELECT DISTINCT ON (s.user_id, s.server_seq) s.user_id, o.action_type
  FROM sent s JOIN ops o ON o.user_id = s.user_id AND o.entity_type = 'TASK' AND o.entity_id = s.entity_id
                        AND o.client_id <> s.client_id AND o.server_seq < s.server_seq
  WHERE s.settled = 'task' ORDER BY s.user_id, s.server_seq, o.server_seq DESC
), grouped AS (
  SELECT user_id, CASE
    WHEN action_type = '[TimeTracking] Sync time spent' THEN 'tracked time'
    WHEN action_type ILIKE '%archive%' OR action_type ILIKE '%delete%' THEN 'archived or deleted it'
    WHEN action_type ILIKE '%plan%' OR action_type ILIKE '%schedule%' THEN 'gave it a date'
    WHEN action_type LIKE '%] LWW Update' THEN 'settled a clash itself'
    WHEN action_type IN ('[Task Shared] updateTask', '[Task Shared] addTask') THEN 'changed or added it'
    ELSE 'something else' END AS did
  FROM partners
), report AS (
  SELECT 1 AS nr, 'accounts' AS what, count(*) AS accounts, count(*) AS n,
         NULL::numeric AS tasks, NULL::numeric AS repeats, NULL::numeric AS missing FROM picked
  UNION ALL SELECT 2, 'days with changes', count(DISTINCT user_id), count(*), NULL, NULL, NULL FROM days
  UNION ALL SELECT 3, 'shared days', count(DISTINCT user_id), count(*), sum(tasks), sum(repeats), sum(missing) FROM shared
  UNION ALL SELECT 10, 'days ' || cell, count(DISTINCT user_id), count(*), sum(tasks), sum(repeats), sum(missing)
            FROM sorted GROUP BY cell
  UNION ALL SELECT 40, 'clashes', count(DISTINCT user_id), count(*), sum(tasks), sum(repeats), sum(missing) FROM judged WHERE is_clash
  UNION ALL SELECT 41, 'clashes not covered', count(DISTINCT user_id), count(*), NULL, NULL, NULL FROM judged WHERE is_clash AND is_new
  UNION ALL SELECT 42, 'of those: around an import', count(DISTINCT user_id), count(*), NULL, NULL, NULL FROM judged WHERE is_clash AND is_import
  UNION ALL SELECT 43, 'of those: over 100 missing', count(DISTINCT user_id), count(*), NULL, NULL, NULL FROM judged WHERE NOT is_import AND missing > 100
  UNION ALL SELECT 44, 'covered clashes with something new, too', count(DISTINCT user_id), count(*), NULL, NULL, NULL FROM judged WHERE news > 0 AND NOT is_new
  UNION ALL SELECT 45, 'clashes with missing numbers only', count(DISTINCT user_id), count(*), NULL, NULL, sum(missing)
            FROM judged WHERE is_clash AND NOT is_new AND tasks + repeats + others + news = 0
  UNION ALL SELECT 50, 'task settled, before that the other device: ' || did, count(DISTINCT user_id), count(*), NULL, NULL, NULL
            FROM grouped GROUP BY did
)
SELECT nr, what, CASE WHEN accounts < 10 THEN 'under 10' ELSE accounts::text END AS accounts,
       CASE WHEN accounts >= 10 THEN n END AS n, CASE WHEN accounts >= 10 THEN tasks END AS tasks,
       CASE WHEN accounts >= 10 THEN repeats END AS repeats, CASE WHEN accounts >= 10 THEN missing END AS missing
FROM report ORDER BY nr, what;

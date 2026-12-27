-- On how many days do devices clash? From data the server already has. Read-only, prints totals only.
--
-- How to read it, set on 2026-12-27, before anyone had seen a number:
--   Under 1 in 100 counted shared days with any sign: today's sync is good enough. In the simulation, 1 in 5
--   days with a sign went wrong (68 of 349), and none of the 421 without one. 421 days still allow for up to
--   7 in 1,000, so together it stays just under 1 in 100. That holds only if real days are like these.
--   More: no verdict. It only shows how often and at what devices clash.
--
-- Signs of a clash:
--   missing: a device numbers its own changes. A missing number is a change that it gave up.
--   settled: "[X] LWW Update". The device that settled a clash sent what it kept of its own.
-- A shared day has changes from two devices, or a clash. Left out are accounts with an app older than
-- 20.0.0 on any device in use (18.22.0 and older never report a version), and days of an import or a
-- repair. Whatever stands for fewer than 10 accounts is printed as "under 10". Days are in UTC.
--
-- Reads 28 days of 400 accounts with two or more devices through the index
-- operations_user_id_received_at_server_seq_idx, one account at a time.
-- If it stops itself after 60 seconds, change LIMIT 400 to LIMIT 100.
SET statement_timeout = '60s';
WITH span AS (
  SELECT (extract(epoch FROM now()) * 1000)::bigint - 28 * 86400000::bigint AS since
), active AS (
  SELECT d.user_id,
         bool_or(coalesce(string_to_array(substring(d.app_version FROM '^\d+\.\d+\.\d+'), '.')::int[]
                          < ARRAY[20, 0, 0], true)) AS is_old
  FROM sync_devices d, span WHERE d.last_seen_at >= span.since
  GROUP BY d.user_id HAVING count(*) > 1
), picked AS (
  SELECT user_id, is_old FROM active ORDER BY md5(user_id::text) LIMIT 400
), ops AS MATERIALIZED (
  SELECT p.user_id, p.is_old, o.*
  FROM picked p, span, LATERAL (
    SELECT x.client_id, x.server_seq, x.action_type, x.entity_type, x.entity_id,
           x.received_at / 86400000 AS day, (x.vector_clock ->> x.client_id)::bigint AS n,
           x.op_type IN ('SYNC_IMPORT', 'BACKUP_IMPORT', 'REPAIR') AS is_full,
           CASE WHEN x.action_type NOT LIKE '%] LWW Update' THEN NULL
                WHEN x.entity_type = 'TASK' AND x.entity_id LIKE 'rpt\_%' THEN 'repeat'
                WHEN x.entity_type = 'TASK' THEN 'task'
                WHEN x.entity_type IN ('TASK_REPEAT_CFG', 'TIME_TRACKING', 'SIMPLE_COUNTER', 'NOTE')
                  OR (x.entity_type = 'TAG' AND x.entity_id = 'TODAY') THEN 'other'
                ELSE x.entity_type END AS settled
    FROM operations x
    WHERE x.user_id = p.user_id AND x.received_at >= span.since
    OFFSET 0 -- keeps Postgres on the index, one account at a time. Without it, it may read the whole table
  ) o
), numbered AS (
  -- No joins from here on: Postgres guesses their size wrong and gets slow.
  SELECT *, sum(is_full::int) OVER (PARTITION BY user_id ORDER BY server_seq) AS fulls,
         n - 1 - max(n) OVER (PARTITION BY user_id, client_id ORDER BY n, server_seq
                              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) > 0 AS is_gap,
         CASE WHEN lag(client_id) OVER item <> client_id THEN lag(action_type) OVER item END AS before
  FROM ops WINDOW item AS (PARTITION BY user_id, entity_type, entity_id ORDER BY server_seq)
), stepped AS (
  -- `before` stands on the first row after another device had the item. `turn` counts these.
  SELECT *, fulls <> lag(fulls) OVER (PARTITION BY user_id, client_id ORDER BY server_seq) AS after_full,
         count(before) OVER (PARTITION BY user_id, entity_type, entity_id ORDER BY server_seq) AS turn
  FROM numbered
), told AS (
  SELECT *, max(before) OVER (PARTITION BY user_id, entity_type, entity_id, turn) AS other_did FROM stepped
), days AS (
  SELECT user_id, day, count(DISTINCT client_id) > 1 OR coalesce(bool_or(is_gap OR settled IS NOT NULL), false) AS is_shared,
         CASE WHEN bool_or(is_old) THEN 'an old app'
              WHEN bool_or(is_full OR (is_gap AND after_full)) THEN 'an import or repair' END AS out,
         coalesce(bool_or(settled = 'task'), false) AS task,
         coalesce(bool_or(settled = 'repeat'), false) AS repeat,
         coalesce(bool_or(settled = 'other'), false) AS other,
         coalesce(bool_or(is_gap), false) AS missing,
         array_agg(DISTINCT settled) FILTER (WHERE settled NOT IN ('task', 'repeat', 'other')) AS new_kinds,
         array_agg(other_did) FILTER (WHERE settled = 'task') AS others_did
  FROM told GROUP BY user_id, day
), counted AS (
  SELECT *, task OR repeat OR missing OR new_kinds IS NOT NULL AS has_sign
  FROM days WHERE is_shared AND out IS NULL
), kinds AS (
  SELECT user_id, unnest(new_kinds) AS kind FROM counted
), partners AS (
  SELECT user_id, unnest(others_did) AS did FROM counted
), report AS (
  SELECT 1 AS nr, 'accounts' AS what, user_id FROM picked
  UNION ALL SELECT 2, 'days with changes', user_id FROM days
  UNION ALL SELECT 3, 'shared days', user_id FROM days WHERE is_shared
  UNION ALL SELECT 4, 'left out: ' || out, user_id FROM days WHERE is_shared AND out IS NOT NULL
  UNION ALL SELECT 5, 'shared days, counted', user_id FROM counted
  UNION ALL SELECT 6, 'ANY SIGN OF A CLASH', user_id FROM counted WHERE has_sign
  UNION ALL SELECT 7, 'of those: an ordinary task settled', user_id FROM counted WHERE task
  UNION ALL SELECT 8, 'of those: a copy of a repeating task settled', user_id FROM counted WHERE repeat
  UNION ALL SELECT 9, 'of those: missing numbers only', user_id FROM counted
            WHERE missing AND NOT task AND NOT repeat AND new_kinds IS NULL
  UNION ALL SELECT 10, 'of those: settled, hardly simulated: ' || kind, user_id FROM kinds
  UNION ALL SELECT 11, 'no sign, but Today, counters, notes, repeat settings or time settled', user_id
            FROM counted WHERE other AND NOT has_sign
  UNION ALL SELECT 12, 'tasks settled, before that the other device: ' || CASE
              WHEN did = '[TimeTracking] Sync time spent' THEN 'tracked time'
              WHEN did ILIKE '%archive%' OR did ILIKE '%delete%' THEN 'archived or deleted it'
              WHEN did ILIKE '%plan%' OR did ILIKE '%schedule%' THEN 'gave it a date'
              WHEN did LIKE '%] LWW Update' THEN 'settled a clash itself'
              WHEN did IN ('[Task Shared] updateTask', '[Task Shared] addTask') THEN 'changed or added it'
              ELSE 'something else' END, user_id
            FROM partners WHERE did IS NOT NULL
), totals AS (
  SELECT nr, what, count(DISTINCT user_id) AS accounts, count(*) AS days FROM report GROUP BY nr, what
), counts AS (
  SELECT *, max(days) FILTER (WHERE nr = 5) OVER () AS counted FROM totals
)
SELECT nr, what, CASE WHEN accounts < 10 THEN 'under 10' ELSE accounts::text END AS accounts,
       CASE WHEN accounts >= 10 THEN days END AS days,
       CASE WHEN accounts >= 10 AND nr BETWEEN 6 AND 11 THEN round(100.0 * days / counted, 1) END AS percent_of_counted
FROM counts ORDER BY nr, what;

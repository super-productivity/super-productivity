-- On how many shared days did a task come back that a person had moved to another day (issue 12926)?
-- One device moved the day's copy of a repeating task. Another one made the same copy itself without having
-- seen the first one, and its own version won. From data the server already has. Read-only, prints totals only.
--
-- How to read line 5: the lines are in the plan (round 6), set on 2026-12-28 before anyone had seen a number.
--   more than 1 in 100 counted shared days: over the maintainer's line, by itself
--   fewer than 2 in 1,000, or fewer than 10 accounts of 1,600: rare
--   in between: it costs real people something, but doesn't decide alone
-- Line 7 stands apart and never decides alone: snoozing or dismissing a reminder also changes the time, the
-- server can't tell that from a new time, and nobody does it on the played days.
-- Checked on played days where the truth is known, see real-clashes-why.md. If somebody moved the task again
-- after the clash, it doesn't count. Rarely, it names a day too many: if the other device had fetched the copy,
-- but sent nothing since, or if it knows more than 20 devices.
--
-- Shared days, old apps, imports and "under 10" as in clashes.sql, but 1,600 accounts. One account at a time
-- through the index. If it stops itself after 60 seconds, change LIMIT 1600 to LIMIT 800, then to LIMIT 400.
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
  SELECT user_id, is_old FROM active ORDER BY md5(user_id::text) LIMIT 1600
), ops AS MATERIALIZED (
  SELECT p.user_id, o.*
  FROM picked p, span, LATERAL (
    SELECT x.client_id, x.server_seq, x.received_at, x.client_timestamp AS made,
           x.received_at / 86400000 AS day, (x.vector_clock ->> x.client_id)::bigint AS n,
           x.op_type IN ('SYNC_IMPORT', 'BACKUP_IMPORT', 'REPAIR') AS is_full,
           x.action_type LIKE '%] LWW Update' AS is_settled,
           CASE WHEN x.entity_type IN ('TASK', 'PLANNER') AND x.entity_id LIKE 'rpt\_%'
                 AND x.entity_id NOT LIKE '%\_sub\_%' THEN x.entity_id END AS copy,
           CASE WHEN x.action_type = '[Task Shared] addTask' THEN 'add'
                WHEN x.action_type IN ('[Planner] Plan Task for Day', '[Planner] Transfer Task') THEN 'date'
                WHEN x.action_type ILIKE '%schedule%' THEN 'time' END AS did
    FROM operations x
    WHERE x.user_id = p.user_id AND x.received_at >= span.since
    OFFSET 0 -- keeps Postgres on the index, one account at a time. Without it, it may read the whole table
  ) o
  WHERE NOT p.is_old
), numbered AS (
  -- No joins: Postgres guesses their size wrong and gets slow.
  SELECT *, coalesce(received_at - lag(received_at) OVER sent > 10000, true) AS is_return,
         lag(server_seq) OVER sent AS seq_before, sum(is_full::int) OVER (PARTITION BY user_id ORDER BY server_seq) AS fulls,
         n - 1 - max(n) OVER (PARTITION BY user_id, client_id ORDER BY n, server_seq
                              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) > 0 AS is_gap
  FROM ops WINDOW sent AS (PARTITION BY user_id, client_id ORDER BY server_seq)
), returned AS (
  SELECT *, sum(is_return::int) OVER sent AS batch, fulls <> lag(fulls) OVER sent AS after_full
  FROM numbered WINDOW sent AS (PARTITION BY user_id, client_id ORDER BY server_seq)
), knowing AS (
  -- The last change that a device had sent before it settled anything in this return: it shows what it knew.
  SELECT *, min(server_seq) FILTER (WHERE is_settled) OVER (PARTITION BY user_id, client_id, batch) AS first_settled
  FROM returned
), told AS (
  SELECT *, max(seq_before) FILTER (WHERE server_seq = first_settled) OVER (PARTITION BY user_id, client_id, batch) AS knew_seq
  FROM knowing
), days AS (
  SELECT user_id, day, count(DISTINCT client_id) > 1 OR coalesce(bool_or(is_gap OR is_settled), false) AS is_shared,
         coalesce(bool_or(is_full OR (is_gap AND after_full)), false) AS has_import
  FROM told GROUP BY user_id, day
), copies AS (
  SELECT *, min(server_seq) FILTER (WHERE is_settled) OVER (PARTITION BY user_id, copy) AS settled_at,
         bool_or(is_full OR (is_gap AND after_full)) OVER (PARTITION BY user_id, day) AS on_import,
         min(made) FILTER (WHERE did = 'add') OVER (PARTITION BY user_id, copy, client_id) AS added
  FROM told
), clashes AS (
  SELECT *, max(client_id) FILTER (WHERE server_seq = settled_at) OVER whole AS settler,
         max(day) FILTER (WHERE server_seq = settled_at) OVER whole AS settled_day,
         bool_or(server_seq = settled_at AND on_import) OVER whole AS is_out,
         (SELECT o.vector_clock FROM operations o WHERE c.server_seq = c.settled_at
           AND o.user_id = c.user_id AND o.server_seq = c.knew_seq) AS knew
  FROM copies c WHERE copy IS NOT NULL AND settled_at IS NOT NULL
  WINDOW whole AS (PARTITION BY user_id, copy)
), seen AS (
  SELECT *, coalesce((max(knew::text) OVER (PARTITION BY user_id, copy)::jsonb ->> client_id)::bigint, 0) < n AS is_unseen,
         -- A copy with a time gets it right when it's made.
         did = 'date' AS is_moved, did = 'time' AND made - coalesce(added, 0) > 5000 AS is_timed
  FROM clashes
), lost AS (
  SELECT user_id, copy, settled_day AS day,
         bool_or(client_id <> settler AND server_seq < settled_at AND is_unseen AND is_moved) AS was_moved
  FROM seen WHERE NOT is_out GROUP BY user_id, copy, settled_day
  HAVING bool_or(client_id <> settler AND server_seq < settled_at AND is_unseen AND did = 'add')
     AND bool_or(client_id <> settler AND server_seq < settled_at AND is_unseen AND (is_moved OR is_timed))
     AND NOT coalesce(bool_or(server_seq > settled_at AND (is_moved OR is_timed)), false)
), report AS (
  SELECT 1 AS nr, user_id FROM picked
  UNION ALL SELECT 2, user_id FROM picked WHERE is_old
  UNION ALL SELECT 3, user_id FROM days WHERE is_shared AND has_import
  UNION ALL SELECT 4, user_id FROM days WHERE is_shared AND NOT has_import
  UNION ALL SELECT 5, user_id FROM (SELECT DISTINCT user_id, day FROM lost WHERE was_moved) d
  UNION ALL SELECT 6, user_id FROM lost WHERE was_moved
  UNION ALL SELECT 7, user_id FROM (SELECT user_id FROM lost GROUP BY user_id, day HAVING NOT bool_or(was_moved)) d
), totals AS (
  SELECT nr, what, count(DISTINCT user_id) AS accounts, count(user_id) AS n
  FROM (VALUES (1, 'accounts'), (2, 'of those: left out for an old app'), (3, 'shared days left out for an import or repair'),
    (4, 'shared days, counted'), (5, 'DAYS ON WHICH A TASK MOVED TO ANOTHER DAY CAME BACK'), (6, 'such tasks'),
    (7, 'days on which only a time got lost, maybe just a snoozed reminder')) w (nr, what)
  LEFT JOIN report USING (nr) GROUP BY nr, what
)
SELECT nr, what, CASE WHEN accounts BETWEEN 1 AND 9 THEN 'under 10' ELSE accounts::text END AS accounts,
       CASE WHEN accounts NOT BETWEEN 1 AND 9 THEN n END AS n,
       CASE WHEN accounts >= 10 AND nr IN (5, 7) THEN round(1000.0 * n / max(n) FILTER (WHERE nr = 4) OVER (), 1) END AS per_1000_days
FROM totals ORDER BY nr;

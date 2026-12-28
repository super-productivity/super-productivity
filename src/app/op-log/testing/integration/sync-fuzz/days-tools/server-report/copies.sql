-- Two devices made the same day's copy of a repeating task, and one of them settled the clash with its own
-- version. What had the other device done to its copy before that? Read-only, prints totals only.
--
-- How to read it, set on 2026-12-28, before anyone had seen a number (real-clashes.md, round 6):
--   only made it: harmless. In the simulation, 2 of 4,502 such copies ended wrong.
--     within the same minute: both apps were running when the day changed.
--     earlier: the settling device made its own copy before its first sync, for example after waking up.
--   planned it: the plan is mostly lost (all 116 in the scenes, 29 of 39 on the played days, issue 12926).
--   tracked time, or changed it (finished, note, title): lost only if the settling device had finished or
--     changed its own copy as well. The server can't see that, so this row is an upper limit.
--   Not in here: changes that the settling device gave up. They only leave missing numbers.
-- Of several things, the first in the order planned, tracked, changed counts.
--
-- The same 400 accounts, 28 days and rules as in clashes.sql: no account with an app older than 20.0.0, no
-- day with an import or a repair, "under 10" for fewer than 10 accounts, one account at a time through the
-- index. If it stops itself after 60 seconds, change LIMIT 400 to LIMIT 100.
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
  SELECT p.user_id, o.*
  FROM picked p, span, LATERAL (
    SELECT x.client_id, x.server_seq, x.action_type, x.entity_id, x.client_timestamp AS made,
           x.received_at / 86400000 AS day, x.op_type IN ('SYNC_IMPORT', 'BACKUP_IMPORT', 'REPAIR') AS is_full,
           coalesce(x.entity_type IN ('TASK', 'PLANNER') AND x.entity_id LIKE 'rpt\_%'
                    AND x.entity_id NOT LIKE '%\_sub\_%', false) AS is_copy,
           x.action_type = '[TASK] LWW Update' AS is_settled
    FROM operations x
    WHERE x.user_id = p.user_id AND x.received_at >= span.since
    OFFSET 0 -- keeps Postgres on the index, one account at a time. Without it, it may read the whole table
  ) o
  WHERE NOT p.is_old
), marked AS (
  SELECT *, bool_or(is_full) OVER (PARTITION BY user_id, day) AS has_import FROM ops
), copies AS (
  -- No joins from here on: Postgres guesses their size wrong and gets slow.
  SELECT *, min(server_seq) FILTER (WHERE is_settled) OVER copy AS settled_at,
         min(made) FILTER (WHERE action_type = '[Task Shared] addTask') OVER maker AS added
  FROM marked WHERE is_copy
  WINDOW copy AS (PARTITION BY user_id, entity_id), maker AS (PARTITION BY user_id, entity_id, client_id)
), settled AS (
  SELECT *, max(client_id) FILTER (WHERE server_seq = settled_at) OVER copy AS settler,
         max(made) FILTER (WHERE server_seq = settled_at) OVER copy AS settled_made,
         bool_or(server_seq = settled_at AND has_import) OVER copy AS is_out
  FROM copies WHERE settled_at IS NOT NULL
  WINDOW copy AS (PARTITION BY user_id, entity_id)
), did AS (
  SELECT user_id, entity_id,
         bool_or(action_type LIKE '[Planner]%'
                 -- A copy with a time gets it right when it's made.
                 OR (action_type ILIKE '%schedule%' AND made - coalesce(added, 0) > 5000)) AS planned,
         bool_or(action_type = '[TimeTracking] Sync time spent') AS tracked,
         bool_or(action_type ILIKE '%archive%' OR action_type ILIKE '%delete%') AS put_away,
         bool_or(action_type IN ('[Task Shared] updateTask', '[TASK] LWW Update')) AS changed,
         bool_or(action_type = '[Task Shared] addTask') AS made_it,
         bool_or(action_type = '[Task Shared] addTask' AND abs(made - settled_made) < 60000) AS same_minute
  FROM settled WHERE client_id <> settler AND server_seq < settled_at AND NOT is_out
  GROUP BY user_id, entity_id
), report AS (
  SELECT 1 AS nr, 'copies of repeating tasks that were settled' AS what, user_id
  FROM settled WHERE server_seq = settled_at AND NOT is_out
  UNION ALL
  SELECT CASE WHEN planned THEN 3 WHEN tracked THEN 4 WHEN changed THEN 5 WHEN put_away THEN 6 WHEN same_minute THEN 1.1 WHEN made_it THEN 2 ELSE 7 END,
         'before that, the other device had ' || CASE
           WHEN planned THEN 'planned it' WHEN tracked THEN 'tracked time on it'
           WHEN changed THEN 'changed it: finished, note, title' WHEN put_away THEN 'archived or deleted it'
           WHEN same_minute THEN 'only made it, within the same minute' WHEN made_it THEN 'only made it, earlier' ELSE 'done something else' END, user_id
  FROM did
)
SELECT nr, what, CASE WHEN count(DISTINCT user_id) < 10 THEN 'under 10' ELSE count(DISTINCT user_id)::text END AS accounts,
       CASE WHEN count(DISTINCT user_id) >= 10 THEN count(*) END AS copies
FROM report GROUP BY nr, what ORDER BY nr;

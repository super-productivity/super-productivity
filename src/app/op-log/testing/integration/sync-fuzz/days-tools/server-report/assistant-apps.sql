-- Of the accounts that used an assistant in the last 30 days: how many have an app open?
-- Reads only capture_grants and sync_devices, and prints totals, no ids.
--
-- How to read it, set on 2026-12-28, before anyone had seen a number: an assistant's change is made by an
-- open app. The share that is not open now has to wait, and the share that is not even open within a day
-- waits longer than a day. open-apps.sql has the same for all accounts (20, 26 and 58% on 2026-12-28).
-- "Now" means seen in the last five minutes. This is one moment: better run it in the morning, at noon and
-- in the evening. An account whose assistant was cut off since can be missing.
SET statement_timeout = '60s';
WITH clock AS (
  SELECT (extract(epoch FROM now()) * 1000)::bigint AS now
), users AS (
  SELECT DISTINCT g.user_id FROM capture_grants g, clock c WHERE g.last_used_at >= c.now - 30 * 86400000::bigint
), seen AS (
  SELECT u.user_id, max(d.last_seen_at) AS at FROM users u LEFT JOIN sync_devices d USING (user_id) GROUP BY u.user_id
), report AS (
  SELECT 1 AS nr, 'accounts that used an assistant in 30 days' AS what, count(*) AS accounts FROM seen
  UNION ALL SELECT 2, 'of those: an app is open now', count(*) FROM seen, clock c WHERE at > c.now - 300000
  UNION ALL SELECT 3, 'of those: within the last hour', count(*) FROM seen, clock c WHERE at > c.now - 3600000
  UNION ALL SELECT 4, 'of those: within the last day', count(*) FROM seen, clock c WHERE at > c.now - 86400000
)
SELECT to_char(now() AT TIME ZONE 'UTC', 'Dy HH24:MI') AS utc, what,
       CASE WHEN accounts < 10 THEN 'under 10' ELSE accounts::text END AS accounts,
       CASE WHEN accounts >= 10 THEN round(100.0 * accounts / max(accounts) FILTER (WHERE nr = 1) OVER (), 1) END AS percent
FROM report ORDER BY nr;

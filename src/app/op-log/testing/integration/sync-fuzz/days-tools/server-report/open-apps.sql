-- How often is one of a person's apps open? From data the server already has. Read-only.
-- Reads only sync_devices (about 20,000 rows) and prints totals, no ids.
--
-- An assistant's change is made by an open app. Without one it waits for the next that
-- opens. A connected app is "seen" at least every three minutes, so "now" means seen in
-- the last five. This is one moment: run it in the morning, at noon and in the evening.
SET statement_timeout = '60s';
WITH clock AS (
  SELECT (extract(epoch FROM now()) * 1000)::bigint AS now
), accounts AS (
  SELECT d.user_id, c.now, max(d.last_seen_at) AS seen,
         max(d.last_seen_at) FILTER (WHERE left(d.client_id, 1) = 'E') AS desktop,
         max(d.last_seen_at) FILTER (WHERE left(d.client_id, 1) = 'B') AS browser,
         max(d.last_seen_at) FILTER (WHERE left(d.client_id, 1) IN ('A', 'I')) AS phone
  FROM sync_devices d CROSS JOIN clock c
  WHERE d.last_seen_at > c.now - 7 * 86400000::bigint
  GROUP BY d.user_id, c.now
)
SELECT to_char(now() AT TIME ZONE 'UTC', 'Dy HH24:MI') AS utc, count(*) AS accounts_7_days,
       round(100.0 * avg((seen > now - 300000)::int), 1) AS open_now,
       round(100.0 * avg((seen > now - 3600000)::int), 1) AS last_hour,
       round(100.0 * avg((seen > now - 86400000)::int), 1) AS last_day,
       round(100.0 * avg(coalesce(desktop > now - 300000, false)::int), 1) AS desktop_now,
       round(100.0 * avg(coalesce(browser > now - 300000, false)::int), 1) AS browser_now,
       round(100.0 * avg(coalesce(phone > now - 300000, false)::int), 1) AS phone_now
FROM accounts;

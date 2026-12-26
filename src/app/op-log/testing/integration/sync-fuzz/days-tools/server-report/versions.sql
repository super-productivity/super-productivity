-- How fast people update, from data the server already has. Read-only.
-- Reads only sync_devices (about 20,000 rows) and prints totals, no ids.
--
-- First table: if old versions had been stopped with this release, how many of the
-- devices in use this week would be locked out today? "42 days_ago, 12.0 locked_out"
-- means: six weeks after a release, 12% still run something older. So it shows what
-- an end date so many weeks after a release would cost.
-- A device without a version counts as older: v18.22.0 and older never report one.
SET statement_timeout = '60s';
WITH releases (name, released) AS (
  VALUES ('19.2.0', date '2026-10-11'), ('19.3.1', date '2026-10-25'),
         ('20.0.0', date '2026-11-06'), ('20.1.0', date '2026-11-21'),
         ('20.2.0', date '2026-11-28'), ('20.3.2', date '2026-12-06'),
         ('20.4.0', date '2026-12-18')
), devices AS (
  SELECT user_id, left(client_id, 1) AS platform,
         string_to_array(substring(app_version FROM '^\d+\.\d+\.\d+'), '.')::int[] AS version
  FROM sync_devices
  WHERE last_seen_at > (extract(epoch FROM now()) * 1000)::bigint - 7 * 86400000::bigint
), pairs AS (
  SELECT r.name, r.released, d.user_id, d.platform, d.version IS NULL AS unreported,
         d.version IS NULL OR d.version < string_to_array(r.name, '.')::int[] AS older
  FROM releases r CROSS JOIN devices d
)
SELECT name AS release, current_date - released AS days_ago,
       round(100.0 * avg(older::int), 1) AS locked_out,
       round(100.0 * avg((older AND NOT unreported)::int), 1) AS with_a_version,
       round(100.0 * count(DISTINCT user_id) FILTER (WHERE older) / count(DISTINCT user_id), 1) AS accounts,
       round(100.0 * avg(older::int) FILTER (WHERE platform = 'B'), 1) AS browser,
       round(100.0 * avg(older::int) FILTER (WHERE platform = 'E'), 1) AS desktop,
       round(100.0 * avg(older::int) FILTER (WHERE platform = 'A'), 1) AS android,
       round(100.0 * avg(older::int) FILTER (WHERE platform = 'I'), 1) AS ios
FROM pairs GROUP BY name, released ORDER BY released;

-- Second table: the reading of issue 10397, to set beside the one of 2026-11-11:
-- 18588 devices, 3408 older (18.3%), 1677 of them with a version (9.0%), 2888 accounts.
SELECT count(*) AS devices_30_days,
       count(*) FILTER (WHERE older) AS older_than_19_2,
       round(100.0 * avg(older::int), 1) AS percent,
       count(*) FILTER (WHERE older AND version IS NOT NULL) AS with_a_version,
       round(100.0 * avg((older AND version IS NOT NULL)::int), 1) AS percent_with_a_version,
       count(DISTINCT user_id) FILTER (WHERE older) AS accounts
FROM (
  SELECT user_id, version, version IS NULL OR version < ARRAY[19, 2, 0] AS older
  FROM (
    SELECT user_id,
           string_to_array(substring(app_version FROM '^\d+\.\d+\.\d+'), '.')::int[] AS version
    FROM sync_devices
    WHERE last_seen_at > (extract(epoch FROM now()) * 1000)::bigint - 30 * 86400000::bigint
  ) d
) e;

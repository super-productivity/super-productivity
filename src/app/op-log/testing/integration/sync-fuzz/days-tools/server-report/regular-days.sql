-- What a normal day looks like, from data the server already has. Read-only.
-- Reads 400 accounts over 14 days (about 100,000 rows) through the index
-- operations_user_id_received_at_server_seq_idx. Prints totals only, no ids.
--
-- The last four columns say what the simulated days would print here. Every
-- simulated day has two devices that both write.
--
-- Row 15 is the one for "go on with the simpler sync or not". Of 300 new simulated days,
-- today's sync with both fixes got 13 wrong, all of them among the 57 on which a change
-- arrived over an hour late and there was a conflict. But 12 of the 13 are travel days (of
-- 43), and of the 14 others only 1 went wrong. So the damaged days are somewhere between a
-- fourteenth and a quarter of row 15.
-- A low value proves little. Of 38 older wrong days, 4 had no change later than 20 minutes.
-- And a change that the uploading device gave up itself never reaches the server.
SET statement_timeout = '60s';
WITH span AS (
  SELECT (extract(epoch FROM now()) * 1000)::bigint - 14 * 86400000::bigint AS since
), active AS (
  SELECT d.user_id, count(*) AS devices
  FROM sync_devices d, span WHERE d.last_seen_at >= span.since GROUP BY d.user_id
), picked AS (
  SELECT * FROM active ORDER BY md5(user_id::text) LIMIT 400
), ops AS MATERIALIZED (
  SELECT p.user_id, o.received_at / 86400000 AS day, o.client_id, o.action_type, o.op_type,
         o.payload_bytes, o.received_at - o.client_timestamp AS waited
  FROM picked p, span, LATERAL (
    SELECT x.client_id, x.action_type, x.op_type, x.payload_bytes, x.received_at, x.client_timestamp
    FROM operations x
    WHERE x.user_id = p.user_id AND x.received_at >= span.since
    OFFSET 0 -- keeps Postgres on the index, one account at a time. Without it, it may read the whole table
  ) o
), changes AS (
  SELECT * FROM ops WHERE op_type NOT IN ('SYNC_IMPORT', 'BACKUP_IMPORT', 'REPAIR')
), days AS (
  SELECT user_id, day, count(*) AS n, count(DISTINCT client_id) AS writers,
         bool_or(action_type = '[TimeTracking] Sync time spent') AS tracked,
         count(*) FILTER (WHERE action_type LIKE '%] LWW Update') AS conflicts,
         bool_or(waited > 60000) AS late, bool_or(waited > 3600000) AS an_hour_late,
         bool_or(waited > 86400000) AS a_day_late
  FROM changes GROUP BY user_id, day
), shared AS (
  SELECT * FROM days WHERE writers > 1
)
SELECT nr, what, value, light, work, heavy, travel FROM (
  SELECT 1 AS nr, 'accounts looked at' AS what, (SELECT count(*) FROM picked)::numeric AS value,
         NULL::numeric AS light, NULL::numeric AS work, NULL::numeric AS heavy, NULL::numeric AS travel
  UNION ALL SELECT 2, 'accounts with two or more devices, %',
    (SELECT round(100.0 * avg((devices > 1)::int), 1) FROM picked), 100, 100, 100, 100
  UNION ALL SELECT 3, 'days with changes', (SELECT count(*) FROM days), NULL, NULL, NULL, NULL
  UNION ALL SELECT 4, 'changes a day, median',
    (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY n) FROM days)::numeric, 24, 132, 266, 159
  UNION ALL SELECT 5, 'changes a day, 90th percentile',
    (SELECT percentile_cont(0.9) WITHIN GROUP (ORDER BY n) FROM days)::numeric, NULL, NULL, NULL, NULL
  UNION ALL SELECT 6, 'days with tracked time, %',
    (SELECT round(100.0 * avg(tracked::int), 1) FROM days), 0, 100, 100, 100
  UNION ALL SELECT 7, 'days on which two devices wrote, %',
    (SELECT round(100.0 * avg((writers > 1)::int), 1) FROM days), 100, 100, 100, 100
  UNION ALL SELECT 8, 'of those: days with a conflict the uploading device won, %',
    (SELECT round(100.0 * avg((conflicts > 0)::int), 1) FROM shared), 8, 13, 19, 91
  UNION ALL SELECT 9, 'of those: such conflicts per 1,000 changes',
    (SELECT round(1000.0 * sum(conflicts) / nullif(sum(n), 0), 2) FROM shared), 10, 2.4, 1.2, 29
  UNION ALL SELECT 10, 'of those: days with a change that arrived after more than a minute, %',
    (SELECT round(100.0 * avg(late::int), 1) FROM shared), 23, 28, 42, 98
  UNION ALL SELECT 11, 'bytes per change, average',
    (SELECT round(avg(payload_bytes)) FROM changes), NULL, NULL, NULL, NULL
  UNION ALL SELECT 12, 'whole state, bytes, median of the last full uploads',
    (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY payload_bytes) FROM ops
     WHERE op_type IN ('SYNC_IMPORT', 'BACKUP_IMPORT', 'REPAIR'))::numeric, NULL, NULL, NULL, NULL
  UNION ALL SELECT 13, 'of the days in row 7: a change arrived after more than an hour, %',
    (SELECT round(100.0 * avg(an_hour_late::int), 1) FROM shared), 12, 17, 17, 96
  UNION ALL SELECT 14, 'of the days in row 7: a change arrived after more than a day, %',
    (SELECT round(100.0 * avg(a_day_late::int), 1) FROM shared), 0, 0, 0, 0
  UNION ALL SELECT 15, 'of the days in row 7: rows 8 and 13 on the same day, %',
    (SELECT round(100.0 * avg((an_hour_late AND conflicts > 0)::int), 1) FROM shared), 3, 6, 9, 87
) report ORDER BY nr;

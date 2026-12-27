-- How many people use today's connector, the one that lets Claude, ChatGPT or a script add
-- tasks? From data the server already has. Read-only, prints totals, no names and no ids.
--
-- docs/plans/2026-10-26-assistant-connector-directories.md (§ 6.5) wants to know this before
-- an assistant may change tasks from anywhere. Connections that were cut off or ran out are
-- deleted by the server, so a few used ones can be missing.
SET statement_timeout = '60s';
WITH clock AS (
  SELECT (extract(epoch FROM now()) * 1000)::bigint - 30 * 86400000::bigint AS since
)
SELECT (SELECT count(DISTINCT d.user_id) FROM sync_devices d
        WHERE d.last_seen_at >= c.since) AS accounts_30_days,
       count(DISTINCT g.user_id) AS with_assistant,
       count(DISTINCT g.user_id) FILTER (WHERE g.created_at >= c.since) AS new_in_30_days,
       count(DISTINCT g.user_id) FILTER (WHERE g.last_used_at >= c.since) AS used_in_30_days
FROM clock c LEFT JOIN capture_grants g ON true
GROUP BY c.since;

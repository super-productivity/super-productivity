# Microsoft To Do import plugin

This bundled, one-time importer adds open Microsoft To Do data to Super
Productivity. It is additive: it never replaces existing app data and is not a
live Microsoft To Do integration.

## Data and privacy boundary

- The user signs in with Microsoft (OAuth 2.0 authorization code + PKCE via
  `PluginAPI.startOAuthFlow`, public client, no secret) and grants only the
  delegated `Tasks.Read` scope. No `offline_access`: there is no refresh token.
- The plugin reads `https://graph.microsoft.com/v1.0/me/todo/lists/delta`
  (or `/me/todo/lists` if delta is refused with 403: Microsoft documents delta
  with `Tasks.ReadWrite`; that endpoint can stop early, so the preview then
  says lists may be missing), each list's open tasks (all tasks, when the user
  opts in to completed ones) with `$expand=checklistItems`, and the attachment
  list (names, not contents) of tasks that have any, until one such listing
  runs out of retries, following `@odata.nextLink` only while it stays on
  `graph.microsoft.com`.
- The token is cleared right after loading. The manifest therefore declares
  `http` and exactly `allowedHosts: ["graph.microsoft.com"]`; the token
  exchange with `login.microsoftonline.com` is done by the host.
- The client ID in `src/ui/oauth-config.ts` belongs to the Super Productivity
  Entra app registration (personal + work accounts, public client flows on,
  delegated `Tasks.Read`). Its redirect URIs: under "Mobile and desktop",
  `http://127.0.0.1` (Electron loopback; Microsoft ignores the port) and
  `com.super-productivity.app://plugin-oauth-callback` (Android and iOS); under
  "Single-page application", one `<web origin>/assets/oauth-callback.html` per
  deployed web origin.
- Microsoft rejects a token request with an `Origin` header for the "Mobile and
  desktop" redirects. Android and iOS don't send one, because Capacitor routes
  the host's request through native HTTP (`CapacitorHttp.enabled`).
- Microsoft's API terms want a public privacy statement (with consent
  revocation links) and a Microsoft no-warranty notice reachable in the app.
  Both live in the `#privacy` section of `docs/wiki/2.27-Import-from-Microsoft-To-Do.md`,
  published at <https://super-productivity.com/docs/how-to/import-from-microsoft-to-do/#privacy>,
  which the sign-in screen links. The Entra registration's privacy statement
  URL should point there too (set in the Azure portal).
- The import is list-by-list and is not transactional. A failure can leave the
  current project partial; the result tells the user which project to delete
  before retrying.

## Mapping and deliberate losses

Each list becomes a project (the default list is renamed
"`<name>` (Microsoft To Do)", duplicate names get a ` (2)` suffix). Open tasks
become tasks; steps become sub-tasks, checked steps done. Notes (HTML reduced
to text), due days, categories and title hashtags (as tags; the hashtags leave
the title, as in the app's short syntax) and, on opt-in, an `important` tag for
starred tasks carry over. The flagged-email list is unselected by default.

Repeats (`src/parse/map-recurrence.ts`) map to repeat configs when Super
Productivity can express them: daily/weekly/monthly/yearly intervals, weekday
sets, monthly on the due day, yearly on the due date, first–fourth weekday of
the month, and an end date. Anything else — a monthly day other than the due
day, "last weekday", a fixed number of occurrences, or a repeat the app rejects
— keeps the next due date and the rule text in the notes.

A reminder (`src/parse/from-graph.ts` `parseReminder`) schedules the task at
the reminder time and sets the reminder to fire then, like "remind at start"
in the schedule dialog. Super Productivity keeps one scheduled time per task,
so a reminder is only imported when it is still ahead, the task does not
repeat (a plugin-created repeat carries no time), and it falls on the due day
or the task has none; otherwise the task keeps its due day and the preview
counts the reminder as not imported. Only UTC reminder times (Graph's default)
are read. Whether a reminder is still ahead is checked again when the import
runs; one that passed while the preview was open falls back to the due day.
The day match uses calendar days, not the app's start-of-next-day offset, so
with a late day start a reminder just after midnight can land on the evening
before.

File attachments, completed tasks, My Day, linked emails/files and list groups
(Graph has no group or order field on lists) are not imported; the preview
lists the counts and names the affected lists, tasks and files. Completed
tasks are imported on opt-in (sign-in step): created done, then dated with
`doneOn` from `completedDateTime` (UTC only; a midnight value is that local
day, as with due days), without reminders or repeats. Dating costs one
`updateTask` per completed task; with "Skip their completion dates" they keep
the day of the import, which the batch create sets. Two more opt-ins set
checked steps' `doneOn` (`checkedDateTime`, else also the day of the import)
and every task's and step's `created` (`createdDateTime`). Everything a task needs after the batch create
goes into its single `updateTask` follow-up; only a repeat needs a separate
`addTaskRepeatCfg` call. Collision detection sees active projects only, so an
archived prior import may not be recognized.

## Batch invariants

`src/map/plan-import.ts` and `src/map/run-import.ts` deliberately:

- send at most 50 operations per awaited `batchUpdateForProject` call;
- create parents before children;
- use `temp-`-prefixed IDs for unresolved parents; and
- replace parent temp IDs with returned real IDs before a later batch call.

Changing any of these can orphan and delete imported subtasks or collapse many
dispatches into one event-loop turn. The batch result is not authoritative, so
the importer re-reads tasks and compares landed counts with the plan.

Due dates, reminders, tags and repeats are follow-up `updateTask` calls because
the batch-create contract does not carry them. `TODAY` is virtual and must never
be written to `task.tagIds`.

## Development

```bash
cd packages/plugin-dev/ms-todo-import
npm test
npm run build
```

Pure parsing, mapping, lossy-summary, localization, and executor behavior are
covered by colocated Jest specs. Also run `npm run plugins:build` from the
repository root after packaging changes.

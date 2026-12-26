# Hosted read-only MCP

Dec 26, 2026 · status: **proposed**, nothing built

Let claude.ai, ChatGPT and other assistants read a user's tasks while no app is
running. It extends the hosted capture connector: same URL, same settings
section, opt-in per connection. Issue: #12664.

Builds on [agent task capture](2026-10-11-agent-task-capture.md) and replaces the
read half of the relay (M5) in the
[connector plan](2026-10-26-assistant-connector-directories.md).

## Decision

**The app uploads a small encrypted copy of its tasks after each sync. The server
opens that copy only while it answers an assistant.**

As long as assistants can't change anything, every change comes from an app, and
that app already has the finished state. So the server never has to rebuild it.

|                                           | Server rebuilds the state from operations                          | **App uploads a copy**                                       |
| ----------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------ |
| Server needs                              | Encryption password                                                | A separate key for the copy                                  |
| Server can see during a call              | Everything, including Jira and CalDAV passwords in the synced data | Only the fields listed below                                 |
| App code on the server                    | About 735 bundled files; new image with every app release          | None                                                         |
| Processes                                 | Own container, one process per user                                | Inside the existing server                                   |
| One call                                  | 35–43 ms after a slower first call                                 | About 3 ms for 1,000 tasks, plus file and database access    |
| New lines (estimate, with tests and docs) | 4,800–9,650                                                        | **2,100–3,850**                                              |
| Depends on the sync design                | Yes                                                                | Hardly: only on the server's change counter                  |
| Fresh as of                               | The last sync                                                      | The last sync **plus upload**, by an app new enough to do it |

The price is the last row. A phone on an old app version changes tasks without
updating the copy. The server notices (see Freshness) and tells the assistant.

## Does it earn its place?

- **Demand is thin:** #12664 has one 👍 and one participant (Dec 2026). #7056
  (14 👍, closed) asked for full control by agents, not for cloud reading.
- **For building it:** daily planning is a must-be-best area, and an assistant
  that can't see tasks can't help plan.
- **So:** build the small version, off by default, and let its use decide about
  anything larger (see After v1).

## Prior art

Checked Dec 2026 through search results, not hands-on.

| App                                                                                          | Where it runs                | Reads and writes                | Encryption                                                  |
| -------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------- | ----------------------------------------------------------- |
| [Todoist](https://raw.githubusercontent.com/Doist/todoist-mcp/HEAD/README.md)                | Hosted, OAuth                | Both, one read-write permission | Not end-to-end                                              |
| [TickTick](https://anythingmcp.com/guides/connect-ticktick-to-chatgpt) (third-party guide)   | Hosted, OAuth or token       | Both                            | Not checked                                                 |
| [Vortex Notes](https://mcpservers.org/servers/vortex-303/vortex-notes) (its own description) | Local, optional hosted relay | Both; `--read-only` switch      | End-to-end, except that the relay holds the assistant's key |

- **Take:** hosted OAuth, removal in settings, a read-only choice, a key that
  belongs to the assistant instead of the account password.
- **Don't take:** one combined read-write permission, or reading as the default.

## What the assistant can read

| In the copy                                                                                                                               | Not in the copy                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Open tasks, and done tasks that aren't archived: title, done, project, tags, parent, planned day and time, deadline, estimate, time spent | Archive and worklog                             |
| Task notes, only if the user allows them                                                                                                  | Settings, sync data, passwords and tokens       |
| Project and tag names, order of Today                                                                                                     | Issue provider settings and imported issue data |
| Time zone and start of day                                                                                                                | Project notes, habits, boards, attachments      |

The fields are an allowlist, as in `toTaskSummary`
(`electron/mcp/mcp-tool-kit.ts`). A new task field stays out until someone adds
it on purpose.

**Tools:** `list_tasks`, `get_task`, `list_projects`, `list_tags`, with the names,
arguments and limits of the desktop MCP server. `create_task` stays as it is.

The server works out Today itself, from the planned day and time, the time zone
and the start of day. It does not trust a stored list, because the day can change
while no app runs. The day's repeating tasks appear only after an app has created
them; the tool description says so.

## Flow

1. In Settings → Sync → AI assistants, the user creates a connection and picks
   **Add tasks** (default) or **Add and read tasks**. Reading has a second
   checkbox, **Include notes**, off by default.
2. Before a reading connection is created, the app says: _"The sync server can
   read this copy of your tasks while it answers your assistant. The assistant's
   provider sees what it asks for."_
3. The app creates the copy key if there is none and uploads the first copy. It
   sends the key along with the request for the connection code or token.
4. The user enters the code in the assistant's sign-in page, as today.
5. After each successful sync, the app uploads a new copy if something changed.
6. A tool call opens the copy, filters it, answers and drops it.

**The permission comes from the code, not from the assistant's request.** Then an
assistant can't ask for more than the user picked, and existing connections stay
add-only. The token response names the scope that was granted.

## Design

### Copy key

- 32 random bytes in a new optional synced field, `sync.assistantReadKey`
  (`{ v: 1, id, key } | null`). `null` means switched off, as with `captureKey`.
- Every device can encrypt with it. It opens nothing but the copy.
- Add it to `SENSITIVE_FIELDS` (`sync-config.service.ts`) and to the privacy
  export (`privacy-export.ts`).
- AES-256-GCM over gzip. Account, key ID and change counter are authenticated
  too, so a copy can't be swapped for another user's or relabelled.

### How the server gets the key

- **While connecting:** in server memory only, at most 10 minutes. A restart in
  between means the user creates a new code. It never goes to the database.
- **After that:** stored encrypted with a key derived (HKDF) from the assistant's
  own token. The database holds only token hashes, so a stolen database opens
  nothing.
- **Renewal:** the assistant sends its old refresh token. In the same transaction
  that rotates the token, the server opens the copy key with the old one and
  encrypts it for the new access and refresh tokens. The two-minute grace period
  returns the same tokens as before, so nothing has to be encrypted again.

This needs two nullable columns on `capture_grants` (key locked with access token,
key locked with refresh token) and one for the granted scope. An empty scope means
add-only.

### Storing the copy

- One encrypted file per user in the server's data folder, replaced atomically.
  Not in Postgres: a copy of 100 KB rewritten all day would grow the write-ahead
  log and the nightly dump.
- One small row per user: change counter, key ID, size, time.
- Limits: 2 MB encrypted, 20 MB unpacked, one upload per minute and account. If
  the copy is too large, the app leaves out notes first, then done tasks, and the
  answer says so.
- Deleted when the last reading connection is removed or expires, when the feature
  or the account is deleted, and when sync data is reset.
- It needs no backup. The next sync uploads it again.

### Freshness

- The app sends the server's change counter (`serverSeq`) it had reached when it
  built the copy.
- The server refuses a copy with a lower counter than the stored one, so a slow
  device can't overwrite a newer copy. It also refuses a counter above its own.
- Every answer has `asOf`. If the account's counter is higher than the copy's, it
  also has `hasNewerChanges: true`.
- Uploads run after a sync that ended `IN_SYNC`, at most once a minute with a
  final one at the end, and only if the content changed. The trigger is the one
  `AgentCaptureService.start()` uses.
- If the app closes before the final upload, the copy stays one step behind until
  any app syncs again.

### Load

Measured on one core of a test machine with invented tasks, every fifth with an
80-word note. "Open" means decrypt, unpack, parse and filter.

| Tasks  | Encrypted copy | Build in the app | Open on the server |
| ------ | -------------- | ---------------- | ------------------ |
| 300    | 36 KB          | 6 ms             | 1 ms               |
| 1,000  | 113 KB         | 8 ms             | 3 ms               |
| 3,000  | 336 KB         | 25 ms            | 8 ms               |
| 10,000 | 1.1 MB         | 82 ms            | 29 ms              |

- 1,000 users with 113 KB each need about 113 MB of disk.
- With 50 uploads a day each, that is about 5.7 GB of incoming traffic a day
  (estimate). If real use is higher, raise the interval before anything else.
- The 2 MB limit keeps a single call far below 100 ms, so sync isn't held up and
  no separate container is needed.

### Security

- Read tools are marked read-only. Task text is wrapped and described as content,
  not instructions, as in the desktop server.
- No task text, key or token in logs. Errors carry codes only.
- Unpacking stops at 20 MB.
- **A stolen assistant token can read the copy** until the user removes the
  connection. The settings list shows when each connection was last used.
- **Changing the encryption password** doesn't replace the copy key. To replace
  it, the user switches reading off and on. The password dialog says so if a
  reading connection exists.
- "End-to-end encrypted" is no longer fully true for the copy. The privacy text,
  consent page and wiki must say that before launch.

## Work

| PR  | Content                                                                                                                       | Lines without tests (estimate) | Based on                                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------- |
| 1   | Server: scope and locked key on connections, renewal, upload and delete route, file store, cleanup, migration, off by default | 400–650                        | `capture-oauth.store` 283, `capture.routes` 212, `capture-key.store` 69 |
| 2   | Server: four tools, Today, freshness                                                                                          | 250–450                        | desktop tools: 106 per tool with more arguments                         |
| 3   | Shared: encrypt the copy, provider methods. App: build the copy, upload, settings                                             | 400–700                        | `agent-capture.service` 285, its settings 200, provider methods 156     |
| 4   | Wiki, privacy text, consent page, release notes                                                                               | 150–300                        | –                                                                       |
|     | Tests in PR 1–3                                                                                                               | 900–1,750                      | about as many lines as code, as in capture                              |
|     | **Total**                                                                                                                     | **2,100–3,850**                |                                                                         |

Everything stays behind `ASSISTANT_READ_ENABLED=false`. The app shows the reading
option only if the server offers it.

**Tests that must exist:**

- Renewal: rotate twice, use the grace period, and renew twice at once. The copy
  opens every time.
- Database and signing key alone can't open a copy.
- User A's connection can't open user B's copy.
- An older device can't replace a newer copy.
- Today is right after midnight, with a late start of day, and in another time
  zone, with no app running.
- An add-only connection sees no read tools and is refused when it calls one.
- E2E on SuperSync: one app adds and plans a task, closes, and the MCP endpoint
  returns it.
- A canary: a synced state full of secrets, and none of them in the copy.

**Released apps:** they ignore the new field and never call the new route. Their
changes show up as `hasNewerChanges`. There is no new action, no change to the
operation format and no schema bump.

## Rollout

1. Legal review of the privacy text. **Nothing goes live before it.**
2. Own account, with claude.ai and ChatGPT, including a renewal after an hour.
3. Invited users.
4. Everyone on the hosted server, still opt-in. Self-hosted servers stay off by
   default.

The directory listings stay add-only for now: a reviewer's code comes from no app,
so there is no copy key to pass on.

## After v1

Only if people use reading. Count connections used in the last 30 days, as for
capture.

- **More to read:** archive and worklog as a second file, uploaded rarely.
- **Changes that wait for an app:** put requests in the capture queue; the next
  app carries them out with its own code. Cheap and safe, but not immediate.
- **Changes that work at once:** needs the server to run the app's code and to
  hold the encryption password. That is the large option from the table above.
  This plan's tools, permissions and settings stay; the copy would go.

## Decisions for the maintainer

1. **Is "as of the last upload" good enough?** Recommended: yes. The alternative
   costs more than twice the code and needs the user's password.
2. **Notes off by default?** Recommended: yes. They hold the most private text and
   the most text from strangers.
3. **How many active reading connections justify the next step?** Set the number
   before launch.

## Not checked

- A real claude.ai or ChatGPT connection with a scope other than the one asked for
- Real accounts, and how often the content really changes in a day
- Upload cost on phones over mobile data
- Whether the app's change counter always equals the server's after its own upload.
  If it lags, `hasNewerChanges` would be wrong. Test this first in PR 1.
- Legal questions

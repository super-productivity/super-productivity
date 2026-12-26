# Question 1: can a full-access MCP work on today's log?

> Dec 26, 2026 · by the session P1 · trial in [`tools/mcp-on-log`](../../../tools/mcp-on-log/README.md), test accounts only

## Answer

**Yes, if the size limit counts the server itself and not everything around it.** Full access, speed, size on the server and correctness are met on this machine, and no released app has to change. The trial has 3,500 lines with tests. A finished product with settings, permissions and texts would probably pass 5,000 (estimate).

In 24 scenarios with real browsers, the result was the same as with an ordinary second device in the assistant's place.

So the MCP alone is no reason to replace or simplify the log. Three things to know:

1. **The server holds the person's encryption password,** locked with the assistant's token. It sees plain text during a call.
2. **Today's faults of sync stay.** The assistant is one more device that writes, so more people would run into them.
3. **Nobody has tried it on the real server** or with Claude or ChatGPT.

## The shape

One device more, as proposed, but with **the app's services instead of only its reducers**. The app already has a local API for its desktop MCP. Its routes, services, effects and reducers run unchanged in Node (666 files of the app, 11 MB). Only storage, locks, dialogs and timers are replaced. So the trial has almost no rules of its own.

Each call takes in what is new, does the change, and sends it as ordinary operations. If somebody else was faster, it starts again on top of that.

Other shapes:

- **Desktop app or an own process at home:** exists or is easy, but needs a computer that is on. That isn't the question.
- **Writing without a state:** enough for adding a task. Archiving, moving and deleting carry the task's data, so they need it.
- **The app uploads a copy** ([plan](https://github.com/super-productivity/super-productivity/blob/claude/hosted-read-only-mcp-plan/docs/plans/2026-12-26-hosted-read-only-mcp.md)): reads only, but the server never needs the password.

## The five limits

| Limit             | Result                                                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Full access** ✓ | 14 tools: tasks, subtasks, projects, tags, notes, archive, time, repeating tasks, up to 100 entries                                                                             |
| **Fast** ✓        | 1,000 + 5,000 tasks: every kind of call within 0.8 s. 10,000 + 20,000: within 2.5 s. First call after a restart: 0.3 s and 0.8 s, plus 0.7 s if the process itself has to start |
| **Small** ✓       | 50 people: 95% of the reads within 0.13 s, of the changes within 0.25 s. 0.3 cores, 330 MB. Normal sync 1 to 3% slower at the median                                            |
| **Right** ✓       | Same result as a second device, also with v20.4.0 and v19.1.0 on the phone                                                                                                      |
| **Simple** (✓)    | 1,830 lines and 1,660 of tests in the trial, without sign-in and settings. An app release forces no server release                                                              |

**Fast**, in ms, with the server and Postgres on the same machine:

| 95% within                          | 1,000 + 5,000 | 10,000 + 20,000 |
| ----------------------------------- | ------------- | --------------- |
| Read all open tasks (at most 1,000) | 44            | 124             |
| Search the archive                  | 94            | 241             |
| Add or finish one                   | 236           | 786             |
| Change 20                           | 252           | 749             |
| Change 100                          | 755           | 2,429           |
| Archive five                        | 150           | 714             |

These are 11 calls of each kind, so 95% is the slowest one. **The very first call after connecting is slower:** 0.8 s and 2.2 s, but 7 s with 5,000 changes in the log. It replays the log once, and makes a key from the password for every device that has written, about 0.2 s each. Until that is moved into the connecting step, other people's calls wait meanwhile.

**Small.** 50 accounts with 1,000 + 5,000 tasks, 4 of 10 calls change something. With every tenth account being a large one: 0.36 s and 0.56 s, 0.5 cores, 340 MB. Normal sync, with the assistants switched on and off every 10 seconds: the median was 1 to 3% slower. The slowest 5% were 5% (sending) and 13% (asking) slower, by about 1 ms. So the 10% holds for the median, not for the slowest requests.

**Right.**

- **Same as a second device:** the phone was offline while 100 tasks were changed, finished, archived or added; both changed the same task; archiving or deleting what the phone tracks or changes; projects, tags, notes, Today; the day's repeating tasks. A newly signed-in device always agreed with the assistant.
- **On the way:** lost answers, the process killed in the middle, somebody faster, two assistants at once, a changed password, a restored server. Nothing was lost or doubled. There the other device was a second copy of the trial, not a browser.
- **Released versions** ended with exactly the same data after 14 kinds of changes, also after being offline.
- **The check notices a fault:** a planted one turned the test red.

**Simple.** If the app gets a new field, it survives the assistant's changes, the archive and back. To let assistants use it takes one line. A new action is ignored until the server is updated, and then the state is built again from the log. Only a new format version (`CURRENT_SCHEMA_VERSION`) stops the assistant until then. The app's own policy avoids that.

## Faults that only an MCP has

All found by the tests or by a second agent that was asked to break the trial. All fixed, each with a test except the counter's own (two assistants at once covers it):

- Archiving again after somebody was faster used the old copy of the task.
- Two accounts in one process mixed up a counter and hung. Now one call at a time.
- A half-sent call was finished later and undid newer changes.
- After a restored server its clock started again, so phones would have ignored its changes.
- The inbox could be deleted. Unknown projects were accepted. The same call twice on purpose counted once.

**Still open:** no reminders ("remind me at 3" sets only the time). More than 100 uploads a minute also block the person's own devices, since the limit is per account. A device that uploads without knowing a fresh import isn't filtered out as in the app, though the server normally refuses that.

## Faults that today's sync has anyway

The same with an ordinary second device. This is what the other two questions are about:

- **The order of lists differs between devices** after both changed a project, subtasks or Today.
- **The planner's list for tomorrow differs** after somebody else finished or moved a planned task.
- **"Done on" of an archived task** is the moment at which each device received it, if it wasn't done before.
- **A finished repeating task is open again** if another device added the same day's task later and tracked time on it. The most serious one.
- **Time is lost** (3 seconds here) if a task is archived elsewhere while it is being tracked.
- **A deleted task comes back** if another device changed it afterwards. That is today's rule.

## Security

- **Kept on the server:** encryption password, sync token, the keys and the last state. All of it locked (AES-256-GCM) with a key made from the assistant's token. Only the token's hash is stored.
- **A stolen database or disk** opens nothing without that token. **A stolen token** opens the whole account until the person disconnects.
- **Somebody who controls the running server** can read what passes through, and the password. That is new.
- **In memory** only during a call, plus the password while the process runs.
- **The person has to agree** that the server can read their data during a call, that the assistant's provider sees what it asks for, and that the synced data includes logins of Jira or CalDAV. The tools never return those.
- **Changing the password** ends every connection.

## Field sync, same calls

The existing measurement on this machine, without sign-in, sending and a second try, so the log's column is the comparable one:

|                           | Field sync's rows | Log, saved state | This trial, everything included |
| ------------------------- | ----------------- | ---------------- | ------------------------------- |
| Read 1,000 open tasks     | 49 ms             | 78 ms            | 38 ms                           |
| The same with the archive | 269 ms            | 99 ms            | 57 ms (search in the archive)   |
| Change 20                 | 75 ms             | 79 ms            | 210 ms                          |
| Finish one task           | 1.5 ms            | not measured     | 94 ms                           |
| Read 10,000               | 569 ms            | 665 ms           | 106 ms (answers 1,000 of them)  |

By estimate, field sync would save 200 to 300 lines (saved state, doing it again) and need no password if each account gets one key. Tools, sign-in and the app's code in Node would be the same. I didn't build it.

## How it was measured, and what is missing

Real sync server and Postgres, real encryption with Argon2id. The trial had 2 of 4 cores and at most 1.4 GB for its data. The server's other 30 GB, its cores and disk could not be tested here. Accounts were invented.

- **Not tested:** the real server and its disk, real accounts, Claude or ChatGPT as the client, phones, Electron, a month of use, Dropbox and WebDAV (the server can't reach them), issue providers, a day that changes during a call.
- **Not built:** OAuth and settings in the app. The server's connector for adding tasks has OAuth already. With it, permissions, undo and texts, I estimate 2,500 to 4,000 lines on top. **Together that is 6,000 to 7,500 lines.** The maintainer has to say what the 5,000 covers.
- **Better on our own server:** let it refuse an upload if anything newer exists. Then a call is in the log completely or not at all, and a third of `account.ts` can go.

**What would change the answer:** if the server must never hold the password, only the read-only copy is left. If most people have far more than 100 changes a day, or accounts with dozens of devices, the first call gets slow. If the 5,000 lines cover the whole product, the answer is no as the limit stands.

## Rows for the plan's table

|                                  | A: keep                                           |
| -------------------------------- | ------------------------------------------------- |
| Wrong, days with an assistant    | for the referee. Here: 0 of 24 because of the MCP |
| MCP: read 1,000 tasks, change 20 | 38 ms, 210 ms (with sending)                      |
| MCP: 50 people at once           | 95% within 0.25 s, 0.3 cores, 330 MB              |
| Old app versions                 | work with the MCP (v20.4.0, v19.1.0)              |

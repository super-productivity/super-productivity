# Question 1: can a full-access MCP work on today's log?

> Dec 26, 2026 · by the session P1 · trial in [`tools/mcp-on-log`](../../../tools/mcp-on-log/README.md), test accounts only

## Answer

**Technically yes, but not with this design on a server that we run.** It needs the encryption password in the running process, and the maintainer's condition is that we must never be able to read it. On a person's own computer or own server it is fine, as they run it themselves.

The log itself is not the obstacle. Full access, speed, size on the server and correctness are met on this machine, and no released app has to change. The trial has 3,500 lines with tests. A finished product with settings, permissions and texts would probably pass 5,000 (estimate), and it is open whether the limit counts all of that.

In 24 scenarios with real browsers, the result was the same as with an ordinary second device in the assistant's place.

So the MCP alone is no reason to replace or simplify the log. Three things to know:

1. **The server holds the person's encryption password,** locked with the assistant's token. It sees plain text during a call. The lock doesn't keep us out: whoever runs the server can read the password from the running process. So on our server this design is out, with each of the three syncs.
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

**Full access** has gaps. The tools can't reorder lists or move a subtask to another parent, change more of a project or tag than its title, or change an archived task without restoring it. Reminders, sections, habits, boards, attachments and settings are missing, too.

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

- **Same as a second device:** the phone was offline while 100 tasks were changed, finished, archived or added; both changed the same task; archiving or deleting what the phone tracks or changes; projects, tags, notes, Today; the day's repeating tasks. A newly signed-in device agreed with the assistant in everything except when an archived task was done, see [the table](#the-24-scenarios).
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

## The 24 scenarios

In **13 of 24** the devices differed in something at the end, and the test is red for them. In 12 of these it also happened with the assistant, in all 13 with an ordinary device. Nothing differed only with the assistant. Without the time of finishing, 6 are left: four orders of a list and two planner lists.

"With one person" compares with an account in which one person did the same on one device, by titles and without times. It was the same in 14 of 24, and the other 10 differed in the same way with the assistant and with the ordinary device.

| Scenario                                            | Differ, assistant | Differ, ordinary device | In what                                            | Other than with one person                                   |
| --------------------------------------------------- | ----------------- | ----------------------- | -------------------------------------------------- | ------------------------------------------------------------ |
| Everything, one after the other                     | no                | yes                     | done on, under 5 s                                 | no                                                           |
| 100 tasks changed, the phone changed others         | yes               | yes                     | done on, under 5 s                                 | no                                                           |
| 100 tasks done, the phone changed ten               | yes               | yes                     | planner (ordinary device: also done on, under 5 s) | no                                                           |
| 100 tasks archived, the phone changed some          | yes               | yes                     | done on                                            | no ¹                                                         |
| Same field                                          | no                | no                      |                                                    | no                                                           |
| Same field, the phone first                         | no                | no                      |                                                    | no                                                           |
| Other fields of the same task                       | no                | no                      |                                                    | no                                                           |
| Archives what the phone tracks                      | yes               | yes                     | done on                                            | no ¹                                                         |
| Deletes what the phone changes                      | yes               | yes                     | order in the project                               | the task is back ¹                                           |
| Changes what the phone deletes                      | no                | no                      |                                                    | no                                                           |
| Moves, the phone tags and plans                     | yes               | yes                     | planner                                            | no                                                           |
| Subtasks of the same parent                         | yes               | yes                     | order of the subtasks (and done on, under 5 s)     | order                                                        |
| Time on both sides                                  | no                | no                      |                                                    | no                                                           |
| Deletes a project, the phone adds to it             | no                | no                      |                                                    | the task is in the inbox, alone it keeps the deleted project |
| Deletes a tag, the phone uses it                    | no                | no                      |                                                    | the tag is gone from the task, alone it stays                |
| The same note                                       | no                | no                      |                                                    | no                                                           |
| Plans for today, the phone too                      | yes               | yes                     | order of Today (and done on, under 5 s)            | order                                                        |
| Restores, the phone archives another                | yes               | yes                     | done on                                            | no                                                           |
| Deletes 20, the phone changed one                   | no                | no                      |                                                    | two tasks are back ¹                                         |
| Archives 20, the phone deleted and archived some    | yes               | yes                     | done on                                            | what the phone deleted and archived ¹                        |
| New day: both add the repeating task                | no                | no                      |                                                    | it is open again                                             |
| New day: done and archived, the phone adds it later | no                | no                      |                                                    | no                                                           |
| Adds 100, the phone adds ten                        | yes               | yes                     | order in the project                               | order                                                        |
| Archives what the phone is tracking right now       | yes               | yes                     | done on                                            | 3 seconds are missing                                        |

¹ One person alone can't do all of it, because the task is gone already. So this column says little there.

"Done on" is when a task counts as finished. If it was archived without being finished, each device enters the time at which it got the news, here 10 to 17 seconds apart. In the control the second device archived it itself, so only two of three devices disagree there.

## If the log were the simpler one

By reading [`simple-log.md`](simple-log.md) and `simple-log.ts` on `claude/sync-q2-simple-log`, nothing built. **The trial would hardly change,** because it already works that way: it keeps no old unsent changes and does a call again on top of what is new. Sync API, encryption, saved state, tools and app services stay.

- **Falls away:** its own way of finishing a half-sent call (`_finish`, `redo` and the code around them), about 70 of 1,830 lines. The shared code for doing changes again would take over.
- **New:** it would have to replay the log exactly as the apps do: one change at a time and at the change's own time, and without changes that didn't know an import. That also closes the open gap with imports. It could cost speed, since the trial now applies everything new in one go. Not measured.
- **Faults gone, if every device uses it:** different orders, planner lists and "done on", since all replay the same log. The finished repeating task stays finished, as adding an entry that exists changes nothing. **Probably gone:** the lost seconds, since time for an archived task goes to the archive. That scenario has time that isn't an operation yet, so it has to be played.
- **Stays:** a deleted task comes back for a newer change. That is a rule there, too. Beside a device with a released version, that device can still show today's faults.

## Security

- **Kept on the server:** encryption password, sync token, the keys and the last state. All of it locked (AES-256-GCM) with a key made from the assistant's token. Only the token's hash is stored.
- **A stolen database or disk** opens nothing without that token. **A stolen token** opens the whole account until the person disconnects.
- **Somebody who controls the running server** can read what passes through, and the password. On our server that is us, and it must not be possible.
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

**What would change the answer:** a shape that never needs the password would bring our own server back. Another session tries two. If most people have far more than 100 changes a day, or accounts with dozens of devices, the first call gets slow. If the 5,000 lines cover the whole product, the answer is no as the limit stands.

## Rows for the plan's table

|                                                                     | A: keep                                           |
| ------------------------------------------------------------------- | ------------------------------------------------- |
| Wrong, days with an assistant                                       | for the referee. Here: 0 of 24 because of the MCP |
| MCP: read 1,000 tasks, change 20                                    | 38 ms, 210 ms (with sending)                      |
| MCP: 50 people at once (not allowed on our server with this design) | 95% within 0.25 s, 0.3 cores, 330 MB              |
| Old app versions                                                    | work with the MCP (v20.4.0, v19.1.0)              |

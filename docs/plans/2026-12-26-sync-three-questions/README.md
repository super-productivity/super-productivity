# Sync and MCP: three questions, one comparison

> **Status: Running since 2026-12-26.** The three questions are the maintainer's. The lead session set the limits before the sessions started. For the simpler log a [first experiment](simple-log.md) existed, for field sync the trial. Only the maintainer changes them. The lead session keeps this file and the page "Sync decisions" up to date.

> **Where it stands, 2026-12-26 late in the evening:** today's log can carry the MCP, but not on a server that we run: we must never be able to read a person's password, and if sensibly possible not the tasks, either. Another session is trying an MCP that we can't read. The other two questions are open, but field sync has missed a limit.
>
> **Question 1, the MCP on today's log: the trial meets four of the first five limits, but not the new sixth one** ([report](https://github.com/super-productivity/super-productivity/blob/claude/sync-q1-mcp/docs/plans/2026-12-26-sync-three-questions/q1-mcp.md)). It takes part in sync as one more device and runs the app's own services in Node, with no app open. In 24 scenarios in real browsers, the result was the same as with an ordinary second device in its place. With 50 people at once, 95% of the calls took at most 0.25 seconds, with 0.3 cores and 330 MB. The lead session checked the code and the raw output. The referee plays its own days against an MCP once its shape is settled.
>
> - **Open, the size:** the trial has 3,500 lines with tests. A finished product with sign-in, settings and texts would have 6,000 to 7,500 (estimate). The limit doesn't say what the 5,000 cover. For the whole product, it is missed. Any sync would need these extra lines, so they don't decide between the three ways. Whether an MCP is worth them is up to the maintainer.
> - **The new condition: we must never be able to read a person's encryption password.** The maintainer set it on 2026-12-26, right after agreeing that the server may keep the password if people opt in. On our server the trial misses it: what it stores is locked, but it works with the password and the data in memory, so whoever runs the server could read both. That would be the same with each of the three ways, so it doesn't decide between them. October's [connector plan](../2026-10-26-assistant-connector-directories.md) had turned down such a server for the same reason. On a person's own computer or own server, the trial's design is still fine.
> - **It covers the tasks, too,** "if this is sensibly possible (and a reasonable trade off)", the maintainer added later that evening. No MCP at our address can do that, but [one on the assistant's side can](#an-mcp-that-we-cant-read). P7 is trying it.
> - **It inherits today's clashes,** see below.
>
> **The simpler log** would have saved 103 of the 898 fixes, too few to make field sync unnecessary ([count](upkeep.md)). The lead session first took that as a reason to stop. The maintainer pointed out what was missing: if field sync isn't chosen, the simpler log only has to beat today's sync. So it has [two bars](#when-is-it-a-yes) now.
>
> Its second version, repeated in full (`74ecfcff17`), with every device on it: none of the 327 days wrong of which today's sync with both fixes gets 20 wrong, 2 of all 445 known days, and 5 of 350 new ones. The devices never differed. With a released version in the account, 29 of the 327 were wrong and today 48, and today's sync gets none of the 29 right. The session has found two causes of the wrong new days and is running everything once more, with days that nobody has seen. Until then the numbers count as not confirmed. About 13,100 lines could go (18,345 with comments and empty lines), 850 more once released versions are gone, and an estimated 2,000 to 3,500 come in. The old code can only go when every provider uses the new way, so not while it is behind a switch. Going back and doing 500 unsent changes again takes about 6 seconds with 10,000 open tasks, and under 1 second with 20. An attack by a second agent then found four ways in which it loses changes without a word and today's sync doesn't. The session has repaired most of them. Restoring a backup over WebDAV still goes wrong on 5 of 40 days. On the three days that it has traced, older unsent changes of another device stayed.
>
> **Today's sync, as the referee played it** ([report](https://github.com/super-productivity/super-productivity/blob/claude/sync-referee/docs/plans/2026-12-26-sync-three-questions/referee.md)): 20 of 46 new days wrong, and 5 of 15 with an assistant. Nearly all of these days are built so that two devices change the same thing, so this is no rate for real life. The 10 ordinary days were all right. Faults of the network and the clock hardly hurt it any more. An MCP on today's sync would inherit these clashes, although it doesn't cause them.
>
> **Field sync:** All 11 faults of the first review are fixed (`f2de9de`), and the builder leaves the branch alone from here on. In the [referee's report](https://github.com/super-productivity/super-productivity/blob/claude/sync-referee/docs/plans/2026-12-26-sync-three-questions/referee.md) it does far better than today's sync wherever a day is written from what people do: 2 of 46 new days wrong instead of 20, none of 15 with an assistant instead of 5, none of 17 more scenes instead of 9. On random days 1 of 40 was wrong, with today's sync 6 of 15. After the 61 written days, the devices never stayed different, with today's sync on 14. The lead session checked the scenes and the raw output.
>
> **But test 1 is missed, twice.** The fixes needed five more rules, one of which replaces a part of an old one, so the list has 28 now and not 23. And the second review found everyday cases again. It counts 15 faults: 11 in the running app, 3 only when the engine ran by itself, and 1 only by reading. Seven of the 11 happen with today's sync, too. Four happen only with field sync: a deleted task comes back if its timer runs on another device, a repeating task goes back to its old rhythm, time rounded on two devices counts twice, and a subtask vanishes from every list after five unusual steps. The faults don't dry up: 14 while it was built, 11 in the first review, 15 in the second. But they got milder, and no sync stopped any more. The maintainer decides what the miss means.

## The questions

1. **Can a full-access MCP work well on today's operation log,** with reasonable server resources and complexity? This is the maintainer's strongest reason to change anything.
2. **Can the operation log be simplified so far** that the debt of failing cases goes away?
3. **Would field sync really solve the problems,** or create new ones?

## Three ways, the same tests

|     | Way          | What it is                                                                                                                                                                                                                                                                                                                                            |
| --- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A   | **Keep**     | Today's sync with the habit fix ([#12927](https://github.com/super-productivity/super-productivity/pull/12927), merged on 2026-12-26), the archive fix ([#12944](https://github.com/super-productivity/super-productivity/pull/12944)) and the limit on further fixes ([#12945](https://github.com/super-productivity/super-productivity/pull/12945)) |
| B   | **Simplify** | The same log, server and files. The server's order decides, and a device does its own unsent changes again on top of what is new. The conflict code goes                                                                                                                                                                                              |
| C   | **Replace**  | [Field sync](../2026-12-26-field-sync-trial.md): one row per entry, a stamp per field, the newer change wins                                                                                                                                                                                                                                          |

The MCP is not a fourth way. Each of the three has to be able to carry it.

## When is it a yes?

**Question 1, MCP on the log.** All six:

| Limit       |                                                                                                                                                                                                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full access | Reads and changes what a person can in the app: tasks, subtasks, projects, tags, notes, the archive, up to 100 entries at once. No app has to run                                                                                                                                                              |
| Fast        | 1,000 open and 5,000 archived tasks: 95% of the calls within 1 second, the first one after a restart included. 10,000 open and 20,000 archived: within 5 seconds                                                                                                                                               |
| Small       | 50 people at once, one call every 10 seconds each, in 2 GB of memory and 2 processor cores of the 32 GB server. Normal sync answers at most 10% slower meanwhile                                                                                                                                               |
| Right       | Released app versions accept its changes. Nothing is lost and no sync stops that would not also happen if a person made the same changes on one more device                                                                                                                                                    |
| Simple      | At most 5,000 lines with tests, and the app's own logic, not a copy of it. An app release does not force a server release on the same day                                                                                                                                                                      |
| Private     | We can never read a person's encryption password. And not the tasks that an assistant asks for, if that is sensibly possible and a reasonable trade-off. Both added by the maintainer on 2026-12-26. The lead session reads it like this: our server never gets a key, neither to the account nor to the tasks |

### An MCP that we can't read

**An MCP at our address can't meet the condition.** An assistant sends its requests to that address, so we see them and our answers in the clear, at least during the call. So the tasks have to be opened on the assistant's side. In all three columns the person's own app makes the changes, and none of them depends much on the sync.

|                               | A small program on the assistant's side holds the key (in trial)                                                                                                                                                                                    | The desktop app's own MCP                                              | Our server opens the copy (out, kept to compare)                  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Reading                       | The app leaves a locked copy of the tasks on our server ([plan](https://github.com/super-productivity/super-productivity/blob/claude/hosted-read-only-mcp-plan/docs/plans/2026-12-26-hosted-read-only-mcp.md)). The program fetches it and opens it | From the desktop app in the background. It does that today             | The same copy, opened on our server during a call                 |
| Changing                      | The program leaves a locked request in a mailbox. An open app of the person carries it out, or the next one that opens                                                                                                                              | The same app, through its local API                                    | The same mailbox                                                  |
| With all devices switched off | Reading works, changes wait                                                                                                                                                                                                                         | Nothing works                                                          | Reading works, changes wait                                       |
| On the computer               | As a normal MCP                                                                                                                                                                                                                                     | As a normal MCP                                                        | As a normal MCP                                                   |
| On the phone and the web      | As a small add-on (a "skill") that Claude or ChatGPT runs in its own workspace. Paid plans only                                                                                                                                                     | Only through the assistant's own desktop app, while the computer is on | As a normal connector                                             |
| What we can read              | When, how often and how big                                                                                                                                                                                                                         | Nothing                                                                | Copy and requests during a call, with a changed server also later |
| What the AI company gets      | What the assistant reads, and the key to the copy and the mailbox                                                                                                                                                                                   | What the assistant reads                                               | What the assistant reads                                          |
| Our server's work             | Keeps and hands over locked files                                                                                                                                                                                                                   | None                                                                   | Opens the copy for each call                                      |

**A change only takes effect in an app,** at once if one is open and otherwise in the next one that opens. So "no app has to run" is met for reading only. With the condition it can't be otherwise, because changing the account takes its key.

**On the phone and the web,** neither Claude nor ChatGPT starts an MCP of the person's own. But both can run a small program in their own workspace:

- **Claude** does it in chats on the web, the desktop and the phone ([skills](https://claude.com/docs/skills/overview.md)). On paid personal plans, the person allows our address once ([settings](https://claude.com/docs/cowork/guide/network-access.md)). The Free plan has no such choice.
- **ChatGPT** does it in "Work" in the cloud, from $20 a month. The code in normal chats can't reach other websites ([tried by Simon Willison](https://simonwillison.net/2026/Aug/30/understanding-chatgpt-work/)). On the web and the phone, a skill has to come inside a plugin ([docs](https://learn.chatgpt.com/docs/build-skills)).
- **Not tried yet in a real account of either.** No session has one.

**What it costs,** compared with a connector: more steps to set up, paid plans only on the phone and the web, and the key to the copy is with the AI company. The person can cut it off with a new key. An assistant may also handle a program worse than a built-in tool. **What it gains:** a break-in at our server gives nothing, there is hardly any load on it, and the same program works on the computer and the phone.

**Is that a reasonable trade-off?** The lead session thinks so. P7 tests it with the same 24 scenarios and the same limit for speed. It also gives the add-on to a fresh assistant, with everyday requests in plain words. If it fails there, the person's own computer is left, and the maintainer decides whether the right column may come back.

**Today's connector for adding tasks** doesn't meet the second part: our server sees the text of a task while it is added. It stays as it is, unless the maintainer wants otherwise.

**Not enough:** handing over the keys made from the password instead of the password. They open the whole account just the same. Protected hardware that the operator can't look into doesn't give a "never" either: assistants connect to our address, so we could answer in its place, take the assistant's token and use it ourselves.

**Question 2, the simpler log.** It has two bars:

- **Better than today's sync.** Then it is what we take if field sync isn't chosen. It needs clearly fewer wrong days than today's sync with both fixes, on the same days and on new ones. It is worse in nothing that matters, has at most 10 rules and at least 10,000 lines fewer in its first version, and locks nobody out.
- **Good enough to make field sync unnecessary.** That needs everything in this table. The upkeep limit of 240 is already missed.

| Gate                       |                                                                                                                                                                                                                                                                                                |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. In the simulation       | At most 9 of the 445 [known days](known-days.csv) wrong (2%), and at most 2% of new ones. The devices never differ. Lost answers, an app closed in the middle of a sync and a wrong clock lose nothing. Beside a released version in the same account: no worse than today. File providers too |
| 2. In the running app      | At most 3 of the 67 hard days wrong, none of the 38 ordinary ones, at most 1 of the 33 with faults, as the referee plays them                                                                                                                                                                  |
| Both: it stays simple      | At most 10 rules, each for a kind of field or change, not for one action. At least 10,000 lines fewer in the first version that has it. At least 240 of the past year's 898 sync fixes would not have been needed (field sync: 320)                                                            |
| Both: nobody is locked out | Released versions keep syncing in the same account, over SuperSync, Dropbox, WebDAV, OneDrive and folders                                                                                                                                                                                      |

**Question 3, field sync.** Both:

- **The faults dry up.** This is [test 1 of the five](../2026-12-26-field-sync-tests.md): after the fixes for the 11 faults, an independent second review finds no everyday case that loses data, and the list stays at 23 rules.
- **It is worth its price.** The price is locking out old versions, moving every account, and new work for Dropbox, WebDAV, OneDrive, folders and iOS. If B passes, field sync has to beat it clearly in failing cases, in upkeep or for the MCP.

## What the answers lead to

| MCP on the log | Simpler log beats today's sync | Then                                                                                                                                                     |
| -------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Yes            | Yes                            | B, and the MCP is built on it. Field sync only if its lower upkeep is worth its price to the maintainer                                                  |
| Yes            | No                             | A, and the MCP is built on it. Field sync is then only about upkeep: C if question 3 is a clear yes                                                      |
| No             | Yes                            | Look at why the MCP failed. If the simpler log cures it, B. Otherwise C if question 3 is a yes, and if not, B with an MCP that only reads and adds tasks |
| No             | No                             | C if question 3 is a yes. Otherwise A, and an MCP that only reads and adds tasks                                                                         |

**Since the new condition, the MCP hardly decides any more.** A server with a key to the account is out with each of the three ways, field sync included. If [one that we can't read](#an-mcp-that-we-cant-read) works, it works with every sync, and the first two rows count. If it fails, field sync wouldn't help, either: then it is A or B, with an MCP on the person's own computer only. What decides between the three is wrong days, upkeep and price.

A yes to C means: go on with tests 2 to 5. It switches nobody.

## Who finds out what

|     | Session                | Finds out                                                                                                                                                                                                                   | Branch                            |
| --- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| P1  | MCP on the log         | Question 1. Builds a small real MCP server that takes part in sync like one more device, tries it against the real server and the running app, and measures it. Then the same calls on field sync's rows                    | `claude/sync-q1-mcp`              |
| P2  | Simpler log            | Question 2. Takes over the [experiment](simple-log.md). Gate 1, then a report. Gate 2 only after the lead session's go                                                                                                      | `claude/sync-q2-simple-log`       |
| P3  | Field sync, the trial  | Question 3. Finishes the fixes for the 11 faults, then stops. No new features                                                                                                                                               | `claude/field-sync-trial`         |
| P4  | Referee                | All three. Builds none of the ways. Writes new hard days, also with an assistant in the account, keeps them to itself, and plays the same ones on A, B and C in the running app. Does the second review of field sync       | `claude/sync-referee`             |
| P5  | Upkeep                 | Questions 2 and 3. Judges the 898 fixes once more: which would the simpler log have made unnecessary?                                                                                                                       | its own, results to the lead      |
| P6  | Lead                   | Overview, checkpoints, page. Has a critic who has not seen any of this attack the recommendation before the maintainer gets it                                                                                              | `claude/vibrant-ramanujan-g7hpaz` |
| P7  | MCP that we can't read | Question 1 under the new condition. Builds the copy, the mailbox and the program on the assistant's side in small. Plays P1's 24 scenarios on it, lets a fresh assistant try it, and compares it with the other two columns | `claude/sync-q1-mcp-mailbox`      |

## In which order

1. **Round 1, all at once:** P1, P2 with gate 1, P3, P5. P4 prepares and plays its days on A, then on C once P3 is done.
2. **Checkpoint 1:** Did the simpler log pass gate 1? Can the log carry the MCP? If B failed, P2 ends here. _Half done: the log can carry the MCP, but not on a server that we run._
3. **Round 2:** P2 builds B into the running app, behind a switch. P4 plays the same days on it. The MCP takes part in the days with an assistant, in the shape that P7 finds.
4. **Checkpoint 2:** The table below is full, the critic has had a go, and the maintainer decides.

## The table to fill

|                                                                                | A: keep                                                                                                                                             | B: simplify                                           | C: replace                                                         |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------ |
| Wrong, 67 hard days in the running app                                         | 13 (master without fixes 21)                                                                                                                        |                                                       | 1                                                                  |
| Wrong, 38 ordinary days in the running app                                     | 0 (4)                                                                                                                                               |                                                       | 0                                                                  |
| Wrong, 20 days with lost answers or a wrong clock                              | 2 (master without fixes 6, on other days)                                                                                                           |                                                       | 0, on the same days                                                |
| Wrong, 13 days with the app closed in the middle of a sync                     | 2                                                                                                                                                   |                                                       | 0, but 2 to 10 seconds of tracked time lost on 9 of them           |
| Wrong, the same 327 [known days](known-days.csv) in the simulation             | 20 (48)                                                                                                                                             | 0, but the last run is still going (first version 33) | 1                                                                  |
| Wrong, the referee's new days                                                  | [20 of 46](https://github.com/super-productivity/super-productivity/blob/claude/sync-referee/docs/plans/2026-12-26-sync-three-questions/referee.md) |                                                       | 2 of 46                                                            |
| Wrong, days with an assistant                                                  | 5 of 15                                                                                                                                             |                                                       | 0 of 15                                                            |
| Of these 61, the devices stay different for good                               | 14                                                                                                                                                  |                                                       | 0                                                                  |
| Wrong, 17 more scenes from what people do                                      | 9                                                                                                                                                   |                                                       | 0                                                                  |
| Wrong, 12 scenes written to break C, from its code                             | 5                                                                                                                                                   |                                                       | 9                                                                  |
| Wrong, random days                                                             | 6 of 15                                                                                                                                             |                                                       | 1 of 40                                                            |
| The tested MCP (not on our server any more): read 1,000 tasks, change 20, bare | 70 ms, 70 ms (the real trial, with sending: 38 ms, 210 ms)                                                                                          |                                                       | 40 ms, 60 ms                                                       |
| The tested MCP: 50 people at once                                              | 95% of the calls within 0.25 s, 0.3 cores, 330 MB                                                                                                   |                                                       | not built                                                          |
| Lines of sync code in the end                                                  | 63,100                                                                                                                                              | about 52,000 to 53,500, new code estimated            | about 25,000 (estimate)                                            |
| Special rules                                                                  |                                                                                                                                                     |                                                       | 28 (23 before the fixes)                                           |
| Of 898 fixes, not needed                                                       | 0                                                                                                                                                   | [103](upkeep.md)                                      | 320                                                                |
| Faults of its own, found so far                                                |                                                                                                                                                     |                                                       | 26, all fixed. 15 more from the second review, 7 of them in A, too |
| Old app versions                                                               | work                                                                                                                                                |                                                       | locked out (18% of the devices in November)                        |
| Dropbox, WebDAV, OneDrive, folders                                             | work                                                                                                                                                |                                                       | missing                                                            |

> **Corrected on 2026-12-26:** the trial had reported 3 of 13 days (today) and 0 of 13 (field sync) for an app that is closed in the middle of a sync. The referee found that the tool never closed anything (`--fault=closed` has no code), so these were ordinary days. The lead session had repeated some of them and missed it. The referee builds the fault and plays it on all three.

## Rules for every session

- **One question.** Anything else gets one line in the report: no fix, no issue.
- **Your own branch only,** started from `claude/vibrant-ramanujan-g7hpaz`. No pull requests, issues or comments. No production server, no real accounts.
- **Measure, then claim.** Say whether a number is measured, counted or estimated. Plant a fault once to show that a check can fail.
- **A clear no is as good as a yes.** Stop and report as soon as a limit is clearly missed. Don't polish, and don't move a limit.
- **The referee's days stay secret.** P1 to P3 don't look at `claude/sync-referee` before checkpoint 2, or the days no longer test anything.
- **Ask the lead session, not the maintainer.**
- **Report** in this folder on your branch, two pages at most: the answer first, then the limits one by one, how it was measured, what is not tested, and what would change the answer. Then send the lead a short message.

## Found on the way

Faults of today's sync that a session came across. They are written down here, not fixed: nobody has reported them.

- **Dropbox, WebDAV and other files:** if the answer to an upload gets lost, another device with a change of its own can stop syncing ("Reducer checkpoint requires pending remote operation"). Found by the session on the habit fix. Now [#12947](https://github.com/super-productivity/super-productivity/issues/12947), with a small fix as a draft ([#12952](https://github.com/super-productivity/super-productivity/pull/12952)). Any kind of change can set it off, not only reordered habits.
- **Habits:** if one device renames a habit while another one counts it, the devices can keep different titles or icons. The maintainer accepted this with the habit fix.
- **SuperSync:** if an account goes back to an older copy on the server, the devices stay different. Found by the field sync trial on all 13 days that tried it.
- **Repeating tasks:** a finished one is open again if another device adds the same day's task later and tracks time on it. Found by the MCP trial, with an ordinary second device too, like the next two.
- **Time:** if a task is archived elsewhere while it is being tracked, the last seconds are lost (3 in the test).
- **Lists:** after two devices changed the same project, subtasks or plan, the order and the planner's list for tomorrow can stay different.

## What waits

- **Tests 3 to 5 of field sync** (Dropbox and WebDAV, the maintainer's phone, a month of real use). They are only worth it if field sync wins here.
- Collaboration, and more fixes for today's sync. The hosted read-only MCP no longer waits: its copy is half of what P7 tries.

## What we don't know about the server

It has 32 GB now, instead of 4 ([#9780](https://github.com/super-productivity/super-productivity/issues/9780)). [`production-capacity.md`](../../../packages/super-sync-server/docs/production-capacity.md) still describes the old one. Open: how many cores, how fast the disk is, and how much memory Postgres may use. The whole database (14 GB in November) would fit into memory now, so slow reads from disk should matter much less.

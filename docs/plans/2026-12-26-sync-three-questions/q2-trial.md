# Question 2, second gate: the simpler log in the running app

> **Status: Report, 2026-12-27.** Measured at `67a9c428ec`, which stays as it is from now on. Off in every normal build, and it refuses the production server. The first report is [here](q2-simpler-log.md).

## The answer

**It works in the app, and it is clearly better than today's sync.** All 100 older days come out right in the app. In the simulation 2 of 350 new days go wrong, today's sync with both of its fixes gets 28 wrong. The devices never differ and the sync never stops.

**The price is the many small things around a sync.** Today's own end-to-end tests showed 28 faults that no scripted day, no pair and no attack had shown. 27 are repaired, 1 is open: it loses tracked time, and today's sync doesn't. Nine of them were in the rules themselves.

**49 of today's 706 end-to-end tests expect something else than the simpler log does on purpose.** Whether that is all right is for the maintainer to decide. The list is below.

## In the running app

SuperSync with a real server, encryption, one save per sync, and all three ways to sync (by hand, right after a change, when the server calls).

|                                                                       | Limit       | Result                      |
| --------------------------------------------------------------------- | ----------- | --------------------------- |
| 38 ordinary older days                                                | none wrong  | **0**                       |
| 29 other hard older days                                              | 3 of all 67 | **0** (today with fixes 12) |
| 33 days with faults or a wrong clock                                  | 1 wrong     | **0**                       |
| New lines, without comments                                           | 3,000       | **about 2,610**             |
| Rules                                                                 | 10          | **12, missed**, see below   |
| [13 checks](../../../tools/simple-sync/checks.mjs) of what no day has |             | all pass                    |

The checks: typing during a sync, the app killed at 10 places, first sync with data, backup, a change refused for good, restore, undo, deleted projects, two tabs, new password, emptied account, no effects while changes are done again.

**The wait,** with 10,000 open and 20,000 archived tasks, in seconds. In brackets a processor four times slower:

| Own unsent + new changes | Simpler log    | Today          |
| ------------------------ | -------------- | -------------- |
| 1 + 0                    | **0.2** (0.3)  | 0.5 (2.0)      |
| 0 + 1                    | **0.5** (0.8)  | 1.4 (3.1)      |
| 1 + 1                    | **0.3** (1.2)  | 1.2 (3.4)      |
| 20 + 100                 | **1.3** (5.3)  | 6.3 (23.7)     |
| 500 + 100                | 9.3 (32.4)     | 9.9 (**26.2**) |
| Screen stands still      | **0.25** (0.3) | 0.34 (1.5)     |

Only a long time offline takes as long as today, and on a slow device longer. The screen stays usable meanwhile.

Raw rows: [the 100 days](q2-app-days.jsonl). Their `wrong` lists also name the order of lists, when work started and ended, and a reminder left over. These three don't count, here as for today.

**Lines in the end:** all code I now rely on was counted as staying, so the 13,065 lines that can go still hold. With 2,610 new ones instead of 2,300 that makes **about 10,400 fewer** (was 10,700), about 51,800 in the end. What Dropbox, WebDAV and folders need in the app comes on top and is not known.

## In the simulation, on unused days

Wrong / devices differ. "Fixed" is today's sync with both fixes, "mixed" is one device with the simpler log beside a fixed one.

|                               | Simpler log | Fixed       | Mixed     |
| ----------------------------- | ----------- | ----------- | --------- |
| 350 new days                  | **2** / 0   | 28 / 16     | 19 / 8    |
| 445 known days                | **1** / 0   | 38 / 21     | 27 / 16   |
| 200 with faults, server       | **25** / 0  | 67 / 34     | 51 / 20   |
| 80 with faults, WebDAV        | **10** / 0  | 43 / 30     | 32 / 23   |
| 99 over WebDAV                | **3** / 0   | 7 / 2       | 7 / 2     |
| 99 over Dropbox               | **3** / 0   | not run     | not run   |
| 40 with a backup, server      | **0** / 0   | 11 / 0      | 7 / 0     |
| 40 with a backup, WebDAV      | **6** / 0   | 20 / 19     | 12 / 9    |
| 4,322 pair runs               | **304** / 0 | 1,122 / 534 | 747 / 197 |
| Sync stopped in the pair runs | **0**       | 40          | 20        |

- **The days with faults:** nothing was lost in any of the 25. A task had not arrived yet when the person wanted to change it.
- **Pairs:** 7 more than this morning. A project or tag that was deleted and later changed elsewhere stays deleted. Today's tests ask for that, and today's sync loses the same seven changes.
- The simpler log played at `2e85c93490`. What changed after it is only used in the app. Raw results: [days](q2-step1-days.csv), [pairs](q2-step1-pairs.csv).

## Today's end-to-end tests

Unchanged tests, [each one](q2-e2e.csv) with its reason:

|                                                                                   | Simpler log | Today   |
| --------------------------------------------------------------------------------- | ----------- | ------- |
| Pass                                                                              | **484**     | **639** |
| Fail on purpose, see below                                                        | 49          | 0       |
| Fail for looking at internals, the result is right                                | 50          | 0       |
| Same, but today's situation did not come up, the end is right                     | 21          | 0       |
| Same, but the edit waits and sync shows an error until the test stops refusing it | 2           | 0       |
| Fail for looking at internals, before they see the result                         | 29          | 0       |
| Fail for an open fault                                                            | **1**       | 0       |
| Need Docker, not here                                                             | 4           | 4       |
| Don't run here (older version, WebDAV, switched off)                              | 63          | 63      |
| Skipped because the one before failed                                             | 3           | 0       |

Internals are error codes, stored rows, log lines and requests. For the 73 in the middle I ran a copy that goes on after such a check. **[Every failed check](q2-e2e-checks.csv) was read:** none is about a title, a time, an order or a list. Most of these copies ran on slightly earlier versions, but the counted one fails at the same first check. The 21 prove less: a kill at a log line of today's sync, or an upload that it would have to refuse, never happened. The 29 say nothing about the result. Flaky: 2 of today's. They failed once, when the computer ran out of memory, and passed on their own. Mine ran once in full, but all but 8 failures (4 of them need Docker) had also shown in an earlier run.

### What it does differently on purpose

These need a decision, not a repair. No test was changed.

| What happens                                                                    | Today's test expects                                  | Simpler log                                               | Tests |
| ------------------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------- | ----- |
| Two devices change different fields of one thing                                | the newer device's whole version wins                 | both changes are kept                                     | 12    |
| Two devices sort the same list                                                  | lists: the first upload wins. Views: the newer change | the later upload wins, everywhere                         | 10    |
| The stored data is damaged                                                      | one device repairs it for all                         | each device repairs what it shows, the log stays as it is | 9     |
| A change today's sync cannot settle                                             | it stops and asks                                     | it goes on, nothing to ask                                | 7     |
| An import, a restored backup or a new password                                  | always asks                                           | asks only if something unknown would be lost              | 3     |
| Tracking adds a task to today that was planned for tomorrow before              | the tracking wins                                     | the plan wins, as the app added it by itself (rule 8)     | 2     |
| The server was put back to an older state                                       | goes on, and the server lacks the rest                | asks which side counts                                    | 2     |
| Two devices rename a task linked to Plainspace, the older name gets there first | that older name wins                                  | the newer name wins everywhere, also in Plainspace        | 1     |
| Somebody else is faster five times in a row                                     | gives the change up                                   | shows an error and tries again at the next sync           | 1     |
| The app is killed exactly between a new password on the server and here         | knows the new one                                     | asks for it                                               | 1     |
| A new device gets a very long history                                           | shows a progress window                               | shows none, the result is right                           | 1     |

## Faults of its own

| Round                                       | Found  | Repaired | Stay  |
| ------------------------------------------- | ------ | -------- | ----- |
| Up to the first report (seven rounds)       | 35     | 27       | 8     |
| Two of those eight, for the second round    |        | +2       | −2    |
| Unused days, second round                   | 1      | 1        | 0     |
| Running app: days and checks                | 4      | 4        | 0     |
| **Only today's end-to-end tests showed it** | **28** | **27**   | **1** |
| **All**                                     | **68** | **61**   | **7** |

- **The two:** the lost change is repaired. The order of cards in a view is no longer compared, as today: the later upload wins.
- **The one from the unused days:** beside a released version, a file could hold a change twice and time counted twice.
- **9 of the 28 were in the rules:** time tracked after a deletion (#10380), a deletion between two edits, counters a plugin creates on two devices, deleted projects (#9009) and tags (#11489), what others changed before they deleted a task, half an issue link, time tracked after somebody rounded it (open), and a subtask that lost its parent.
- **19 were around them,** such as nobody being asked before something is replaced, tracking that stopped when news came, or an empty bin.
- **What this says:** the scripted days were nearly perfect while 28 faults were still there. More of this kind have to be expected, mostly around imports, passwords and moving between accounts.

**The open one:** you round a day's times on the computer. Afterwards you track a minute on the phone, before both have synced. That minute is gone. Today's sync keeps it (#10215). Seven lines repair it, in a [patch](q2-not-counted-rounding.patch) that is not in the counted version.

**One of them is in today's code too** (by reading, I only saw it happen in my build)**.** `getUnsynced()` can put a row in its cache twice if it is written while the rows are read. It then goes out twice, and the server refuses the second one. The simpler log works around it.

**Rules: 12, not 10. That misses the limit.** Both new ones are exceptions that today's tests ask for: _stays deleted_ (projects and tags) and _highest count_ (a counter created twice). #10380 needed none, it is rule 2.

## Not tested

- A released version in the same account, and WebDAV, Dropbox, OneDrive or folders in the app. The simulation covers the first and WebDAV and Dropbox.
- Desktop and phone apps: everything ran in Chromium.
- Real accounts and real use over weeks.

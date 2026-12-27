# Question 2, second gate: the simpler log in the running app

> **Status: Draft, 2026-12-27.** Measured at `67a9c428ec`, which stays as it is from now on. Off in every normal build, and it refuses the production server. The first report is [here](q2-simpler-log.md).

## The answer

**It works in the app, and it is clearly better than today's sync.** All 100 older days come out right in the app. In the simulation 2 of 350 new days go wrong, today's sync with both of its fixes gets 28 wrong. The devices never differ and the sync never stops.

**The price is the many small things around a sync.** Today's own end-to-end tests showed 27 faults that no scripted day, no pair and no attack had shown. All 27 are repaired. Eight of them were in the rules themselves.

_Still being measured._

## In the running app

SuperSync with a real server, encryption, one save per sync, and all three ways to sync (by hand, right after a change, when the server calls).

|                                                                       | Limit       | Result                      |
| --------------------------------------------------------------------- | ----------- | --------------------------- |
| 38 ordinary older days                                                | none wrong  | **0**                       |
| 29 other hard older days                                              | 3 of all 67 | **0** (today with fixes 12) |
| 33 days with faults or a wrong clock                                  | 1 wrong     | **0**                       |
| New lines, without comments                                           | 3,000       | **about 2,640**             |
| [13 checks](../../../tools/simple-sync/checks.mjs) of what no day has |             | all pass                    |

**The 13 checks:** typing while a sync runs, the app killed at 10 places, first sync of a device with data, import and backup, a change the server refuses for good, restore from the archive, undo, deleted projects, two tabs, a new password, an emptied account, and that nothing the app does by itself runs while changes are done again.

_Still being measured._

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
- The numbers of the simpler log come from its last version. Raw results: [days](q2-step1-days.csv), [pairs](q2-step1-pairs.csv).

## Today's end-to-end tests

_Still being measured._

### What it does differently on purpose

These need a decision, not a repair. No test was changed.

| What happens | Today's test expects | Simpler log | Tests |
| ------------ | -------------------- | ----------- | ----- |

_Still being measured._

## Faults of its own

| Round                                       | Found  | Repaired | Stay  |
| ------------------------------------------- | ------ | -------- | ----- |
| Up to the first report (seven rounds)       | 35     | 27       | 8     |
| Two of those eight, for the second round    |        | +2       | −2    |
| Unused days, second round                   | 1      | 1        | 0     |
| Running app: days and checks                | 4      | 4        | 0     |
| **Only today's end-to-end tests showed it** | **27** | **27**   | 0     |
| **All**                                     | **67** | **61**   | **6** |

- **The two:** the lost change is repaired. The order of cards in a view is no longer compared, as today: the later upload wins.
- **The one from the unused days:** beside a released version, a file could hold a change twice and time counted twice.
- **8 of the 27 were in the rules:** time tracked after a deletion (#10380), a deletion between two edits, counters a plugin creates on two devices, deleted projects (#9009) and tags (#11489), what others changed before they deleted a task, half an issue link, and a subtask that lost its parent.
- **19 were around them:** five times nobody was asked or warned before something was replaced, or was asked without need. Three times something unreadable or tampered was handled wrongly. The rest: tracking stopped when news came, the bin stayed empty, a backup copy or notice was missing, a change went out twice.
- **What this says:** the scripted days were nearly perfect while 27 faults were still there. More of this kind have to be expected, mostly around imports, passwords and moving between accounts.

**One of them is in today's app too.** `getUnsynced()` can put a row in its cache twice if it is written while the rows are read. It then goes out twice, and the server refuses the second one. The simpler log works around it.

**Rules: 12, not 10.** New are _stays deleted_ (projects and tags) and _highest count_ (a counter created twice). #10380 needed none, it is rule 2.

## Not tested

- A released version in the same account, and WebDAV, Dropbox, OneDrive or folders in the app. The simulation covers the first and WebDAV and Dropbox.
- Desktop and phone apps: everything ran in Chromium.
- Real accounts and real use over weeks.

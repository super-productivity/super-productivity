# The simpler log: pairs of actions and faults of its own

> **Status: Belongs to the [report](q2-simpler-log.md), 2026-12-27.** Measured at `fe9996daa6`. The numbers for today are without the two fixes.

## All pairs of actions

2,161 pairs, both orders of sending, 4,322 runs per engine:

|                          | Today | Simpler log | Field sync (its count) |
| ------------------------ | ----- | ----------- | ---------------------- |
| Wrong                    | 1,148 | **309**     |                        |
| Devices differ           | 534   | **0**       |                        |
| Later change lost        | 74    | 59          | 80                     |
| Time on another task     | 96    | 22          | 34                     |
| Lost with what it was in | 17    | 7           | 8                      |
| Order                    | 164   | 103         | 16                     |

**What is still wrong,** by cause. Today's sync gets 286 of the 309 wrong too:

| Cause                                                            | Runs | Only mine | Repairable within the 10 rules?                           |
| ---------------------------------------------------------------- | ---- | --------- | --------------------------------------------------------- |
| Folders: the newer whole menu wins                               | 123  | 1         | Yes, compare folder by folder                             |
| Project deleted while its tasks are changed                      | 68   | 0         | Partly. Lost edits yes; what a delete takes is a decision |
| Boards: the newer whole board wins. My last repair caused the 12 | 48   | 12        | Yes, compare panel by panel                               |
| Other deletes: a repeat or tag comes back without its links      | 23   | 4         | Yes                                                       |
| Archived at the same moment: project, attachments                | 15   | 0         | No, released versions ignore it in the archive            |
| Subtask moves and their times                                    | 13   | 3         | Mostly, the app's own repair mends the lists              |
| Time or counts typed in on both sides add up                     | 5    | 3         | Yes                                                       |
| Attachments, colours and export settings changed on both sides   | 14   | 0         | Yes                                                       |

The two wrong days: a parent's estimate (week 8) and the project of a task archived at the same moment (travel 7718). Today's sync gets both wrong.

## Faults of its own

| Round                       | Found  | Repaired | Stay  |
| --------------------------- | ------ | -------- | ----- |
| First version               | 4      | 4        | 0     |
| Second version, while built | 5      | 5        | 0     |
| Attack by a fresh reader    | 11     | 8        | 3     |
| Repeat of the attack        | 1      | 1        | 0     |
| New days                    | 3      | 2        | 1     |
| All pairs, first look       | 7      | 7        | 0     |
| Final run                   | 4      | 0        | 4     |
| **All**                     | **35** | **27**   | **8** |

**They got rarer on normal days, but not reliably milder.** Three of the 35 came from my own repairs, among them the lost change. That is the pattern this was meant to end.

The eight that stay: devices in different time zones; more than 2,000 changes missed in a file (never seen on a day); a deleted task back in the archive (today too); the project of a task archived at the same moment (today too); the lost change; whole boards; typed-in values; subtask totals (each of the last three partly today too).

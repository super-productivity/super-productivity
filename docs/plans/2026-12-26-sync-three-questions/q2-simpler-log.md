# Question 2: can today's log be simplified?

> **Status: Report on gate 1, 2026-12-27.** Simulation only. Measured at `fe9996daa6`. The app doesn't use any of it.

## The answer

**Technically yes, but not everything planned is met.** With the simpler log on all devices, 1 of 445 known days goes wrong (today 83), 1 of 350 new days (today 45), and the devices never differ.

Against the fixed limits it **fails two**:

- **Upkeep:** 103 of 898 past fixes would not have been needed, 213 in the kindest reading. The limit is 240.
- **Lost answers:** a change to an archived task can disappear if sending it fails once. I caused this fault with a late repair. One added line cured both days it hit, in a scratch copy only.

**Fewer lines come late:** the first version, behind a switch, has about 2,300 lines more. About 10,700 fewer is the version in which the old code goes.

Against the bar that counts now (**clearly better than today with both fixes, worse in nothing that matters**): only the known days exist for today _with_ the fixes, and there it is clearly better: 1 wrong of 381 against 38. All other numbers for today are without them. Worse than today are the lost change, 23 of 4,322 pair runs, and the wait after many unsent changes. Beside released versions it is better than today, but I can't show that it beats today with both fixes.

## The limits

| Limit                                            | Result                                                                                                                                                                                                                                  |                    |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Known days: at most 9 of 445                     | **1.** On the 381 days on which today was also measured with both fixes **1**, today with them 38. On the 327 that field sync played too **0**, against 20                                                                              | met                |
| New days: at most 2%                             | **1 of 350,** on days no version was repaired against                                                                                                                                                                                   | met                |
| Devices never differ                             | **0** in any field on those 795 days, 0 in 4,322 pair runs (today 534)                                                                                                                                                                  | met                |
| Lost answers, app closed                         | 16 of 100 wrong, 2 of them also without faults. In 12 the task had not arrived yet, so the person could not change it; in 1 the comparison itself skipped a change. **1 lost a change.** Over WebDAV 4 of 40: 3 not arrived, **1 lost** | **missed**         |
| Wrong clock                                      | 10 minutes ahead 1 of 100, a day behind 1 of 100 (today 8 and 9)                                                                                                                                                                        | met                |
| Beside a released version                        | 48 of 445 wrong (today 83), none that today gets right. New days 19 of 120 (today 25). Devices still differ on 18 of the 445                                                                                                            | met                |
| File providers                                   | WebDAV and Dropbox 1 of 99 each (today 22), beside a released version 12. OneDrive and folders share that code and were not run                                                                                                         | met, in simulation |
| Backups                                          | Server 0 of 40 wrong (today 9). WebDAV 5 of 40 (today 23): another device's older unsent changes stay instead of being dropped                                                                                                          | better             |
| At most 10 rules                                 | 10, but see _together_ below                                                                                                                                                                                                            | met                |
| At least 10,000 lines fewer in the first version | **About 2,300 more,** as long as it is behind a switch. About 10,700 fewer (estimate, strictest reading 7,800) only in the version in which the old code goes                                                                           | only later         |
| At least 240 of 898 fixes                        | 103, at most 213 (counted by the upkeep session)                                                                                                                                                                                        | **missed**         |

**Mixed accounts are the weak spot.** On the 381 days they get 48 wrong. Today with both fixes gets 38, but only if every device has the fixes. Repeating tasks and habits cause most of it, on the released side. Mixed with a _fixed_ version is not measured.

**The price** is time (10,000 open and 20,000 archived tasks; in brackets a processor four times slower): 1 own and 1 new change 0.02 s (0.09), 20 and 100 0.8 s (3.5), **500 and 100 6 s (28)**. So a wait after many changes offline.

## The ten rules

Switched off one by one on 68 days (one is wrong anyway), then on 316 pair runs (24 are wrong anyway):

| Rule                                                                        | Wrong without it | Example                    |
| --------------------------------------------------------------------------- | ---------------- | -------------------------- |
| 1. _clock:_ replay each change alone, at its own time, in the server's time | 1 day; see below | travel, clock a day behind |
| 2. _newer:_ same field, or one side deleted: the newer change wins          | 5 days, 37 runs  | work 278                   |
| 3. _together:_ date with reminder, done with its date                       | 1 day, 24 runs   | none                       |
| 4. _sum:_ counts and times of a day add up                                  | 24 days          | light 125                  |
| 5. _sets:_ added and removed tags both hold                                 | 1 day, 31 runs   | pair `tag:tag`             |
| 6. _exists:_ adding what is there, archived or deleted changes nothing      | 3 days           | travel 7                   |
| 7. _archived:_ stays archived, others' changes go along                     | 4 days, 35 runs  | work 251                   |
| 8. _automatic:_ what the app did by itself never beats a person             | 3 days           | week 2                     |
| 9. _import:_ an import drops older unsent changes                           | 2 days           | restore 7302               |
| 10. _unseen:_ a delete only takes what its device had seen                  | 1 day, 28 runs   | pair `mDelete:addSub`      |

So the check can fail. _clock_ only shows with a wrong clock: 3 of 100 instead of 1. _together_ made nothing wrong, only the order in Today in 3 of another 340 runs. It may be unnecessary.

Today's sync has [90 rules](q2-rules-today.md) by the same yardstick, each with its file. 42 go, 21 stay while released versions share the account, 27 stay. **First version: 48 + 10 = 58. In the end: 27 + 10 = 37.**

## Lines, without comments and empty ones

|                                                                                            | Lines               |
| ------------------------------------------------------------------------------------------ | ------------------- |
| Can go in the first version without the old way ([file by file](q2-count.csv), by reading) | 13,065              |
| New: the experiment 1,029 + what the app needs on top, about 1,300 (estimate)              | 2,300 (1,900–3,100) |
| **Net**                                                                                    | **about 10,700**    |
| Can go once released versions are gone                                                     | 850                 |
| Stays, in the files judged                                                                 | 15,619              |

- **Goes:** finding and settling clashes, operations that repair operations, re-sending refused ones. A developer no longer has to understand which side won and why, or teach the conflict code each new action.
- **Stays:** the log, saving, imports and encryption, the file format, and the server's conflict check for released versions.
- **New to understand:** reducers have to give the same result on every device. By reading, 17 visibly don't. Replaying at the change's own time covers most of them. Time zones and the start of the day stay open.

## Pairs and own faults

- **All 4,322 pair runs:** 309 wrong, today 1,148, and today gets 286 of the 309 wrong too. Three causes make up 239: folders and boards, where the newer whole list wins, and deleted projects.
- **35 faults of its own so far,** 27 repaired, 8 open. Today's sync has five of the eight at least partly. They got rarer on normal days, but not reliably milder: three came from my own repairs, among them the lost change. That is the pattern this was meant to end.
- Most of the rest could be repaired within the ten rules. [Every cause and every round](q2-details.md).

## How it would get to people

1. **Behind a switch, per device.** The server first gets a small addition: accept only if nothing has arrived since. Old and new devices can share an account. Cost: 2,300 lines more, nothing goes, and every sync change is made and tested twice.
2. **On for everyone,** all providers at once. If only SuperSync switches, the old code has to stay.
3. **The old code goes** one or two releases later. That doesn't have to wait for released versions, which bring their own. But going back to an older app then needs a way to hand over the unsent changes.
4. **The last 850 lines and 21 rules** go once no released version shares an account.

## For the plan's table, column B

| Row                                | Value                                                  |
| ---------------------------------- | ------------------------------------------------------ |
| Wrong, known days                  | 1 of 445 (0 of 327). Beside a released version 48 (29) |
| Lines of sync code in the end      | about 51,500 (estimate)                                |
| Special rules                      | 58 at first, 37 in the end (today 90)                  |
| Of 898 fixes, not needed           | 103, at most 213                                       |
| Faults of its own, found so far    | 35, 8 of them open                                     |
| Old app versions                   | work, about as badly as today                          |
| Dropbox, WebDAV, OneDrive, folders | work (Dropbox and WebDAV simulated)                    |

## How it was measured, and what is not tested

- **Method:** the app's real reducers and archive code in a browser, with a simulated server and files. Each day is compared with one device that did everything in order. The order of lists and work-session times don't count as wrong. Raw results: [days](q2-results-days.csv), [pairs](q2-results-pairs.csv).
- **Today's numbers** for files, clocks and backups on the server were taken on the same days a few hours earlier; its code did not change.
- **Not tested:** the running app, real providers, two tabs, encryption and old data formats in the download, first sync of a device that has data, a change the server refuses for good (it is sent again forever). The days contain no undo, restore from the archive or deleted projects; only the pairs and the attack do.

## What would change the answer

- **To a yes:** the lost change repaired and all fault days run again, mixed accounts measured against today _with_ both fixes, and the running app confirming it.
- **To a no:** 240 fixes stays a hard limit, mixed accounts have to be as good as pure ones, or the app needs over 3,000 new lines.

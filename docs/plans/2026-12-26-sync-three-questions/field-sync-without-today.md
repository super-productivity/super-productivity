# Today's sync, deleted on trial

**Yes: more than half of today's sync would go, not just a quarter.** On this throw-away branch it is deleted, and the app runs without it. Of 63,900 lines, 22,150 stay and field sync has 4,150: **26,300 lines.** What is still missing adds an estimated 2,100 to 4,100. That makes 28,400 to 30,400, or less than half of the 63,100 lines counted for `size.md`. The line was 47,300.

**How sure?** Very sure about the quarter: the estimate would have to be wrong by five times. Less sure about the exact number, because the file part and the move aren't finished.

**It still works.** It builds, starts, and syncs between browsers over SuperSync. The 67 scripted days come out as before.

## The count

Lines of code without comments. _Slanted_ rows are estimates, the high end.

|                                       | App        | Packages  | Server    | Native    | All        |
| ------------------------------------- | ---------- | --------- | --------- | --------- | ---------- |
| Today                                 | 44,963     | 9,601     | 7,626     | 1,705     | **63,895** |
| Left of it                            | 12,709     | 6,426     | 1,853     | 1,163     | **22,151** |
| Field sync itself                     | 3,782      | 0         | 365       | 0         | **4,147**  |
| _Missing: files_                      | _1,600_    | _100_     | _0_       | _0_       | _1,700_    |
| _Missing: move of old accounts_       | _650_      | _0_       | _150_     | _0_       | _800_      |
| _Missing: reminders on Android_       | _0_        | _0_       | _0_       | _700_     | _700_      |
| _Missing: old data, checks, the rest_ | _850_      | _0_       | _50_      | _0_       | _900_      |
| **At the end**                        | **19,591** | **6,526** | **2,418** | **1,863** | **30,398** |

- **Behind the estimates:** the file branch has 530 lines so far (`69e31110a7`), the move branch 454 (`14b426ad8d`). Neither has a report.
- **The script counts 63,687 for the commit of `size.md`,** 0.9% more than its 63,100. A count of all production code, without my categories, falls by 46,710. So nothing was only moved elsewhere.
- **What stays** has little to do with merging: connections to Dropbox, WebDAV and so on (5,465), checking and repairing backups (4,370), passwords and dialogs (4,300).

### Three states

| State                                       | Lines            | Compared with today |
| ------------------------------------------- | ---------------- | ------------------- |
| 1. Everybody has moved, files too           | 28,400 to 30,400 | less than half      |
| 2. SuperSync has moved, files stay on today | about 59,000     | **7% less**         |
| 3. No file sync at all                      | 22,000 to 23,200 | about a third       |

- **In between, almost nothing is won.** About 10,000 lines could go (1,100 of that estimated), and 5,100 to 5,650 come: field sync, the move, reminders. All 90 rules stay, and field sync's own come on top. The gain only comes when files move too, or go.
- **Without file sync,** 6,400 to 7,200 lines less than in state 1.

### Tests and rules

- **Tests:** of 232,700 lines, 65,100 are left (72% less). Only 770 of them are about field sync. Many deleted ones describe situations it must get right too.
- **End-to-end tests (66,800 lines) are untouched.** Sorted by words in the files: 15,500 need file sync, 36,400 look inside today's engine at least once, 14,900 only check what a person sees.
- **The 90 rules:** 52 are gone for good, 33 come back in another form, 5 stay the same. By group, gone: settling clashes 11 of 22, repairing 18 of 20, replaying 13 of 29, whole state and log 10 of 19. This is my judgement from reading. Rules that field sync adds aren't counted.

## Does it still run?

- **67 days,** played by the build before and the build after: the same two days are wrong in both. One is the known one, an old sum in a parent's estimate. In the other, the script adds a subtask to a task archived hours before. Nobody can do that in the app, and today's sync "fails" there too. The trial didn't note its days, so I chose 67 of the same kinds.
- **Size:** 5% less to download (2.29 instead of 2.42 MB compressed), 9% less at the start.
- **Speed,** one run each on this machine:

| Tasks  | Start: today / field sync before / after | Right after a change   | A changed title is saved |
| ------ | ---------------------------------------- | ---------------------- | ------------------------ |
| 1,000  | 473 / 372 / 355 ms                       | 597 / 540 / 506 ms     | 20 / 18 / 7 ms           |
| 10,000 | 808 / 395 / 378 ms                       | 826 / 1,307 / 1,196 ms | 32 / 27 / 17 ms          |

- **Tests:** all that are left pass, 17,787 for the app, and those of packages, server and Android.
- **In the browser,** with the real dialogs: field sync's 15 tests pass. Of 37 of today's SuperSync tests, 26 pass, 7 fail, 4 didn't run. Five of the 7 read or block the old protocol, two fail the same way before deleting.
- **Not tried:** the desktop app, a real phone, a full account, updating a server that has data.

## What people would lose, and what it takes to keep it

| Lost                                                                                                           | To keep it                                                                     |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Sync with files                                                                                                | Being built, 900 to 1,700 lines                                                |
| Reminders from other devices while the Android app is closed, and the check whether a reminder is still wanted | A reader for rows, 500 to 700 lines                                            |
| Data from version 16 and older                                                                                 | 200 to 350 lines, or "open an older version first"                             |
| Restoring from the server's history                                                                            | Nothing: refused for encrypted accounts already. The copies on the device stay |
| Accounts without encryption                                                                                    | A password for everybody. People have to be told                               |
| Checking all data after a sync                                                                                 | Up to 300 lines, if wanted                                                     |
| The version of a device in the list of devices                                                                 | About 20 lines                                                                 |
| For whoever runs a server: size report, recovering a user, other scripts                                       | 2,984 lines went. They aren't in the 63,100. Perhaps a tenth is needed again   |
| Old servers of one's own                                                                                       | They have to be updated before the app                                         |

All 30 things that use today's sync are in the `-uses` file, with two corrections of my first list.

## What surprised me

- **Today's code did quiet work for the trial,** such as telling people that saving failed (kept, 15 lines). And the trial takes a full app for an empty one: it offers a backup at every start, on Android it can restore one without asking (fixed here).
- **Late devices are the hard part, not late accounts.** Whoever opens an old app after a year has changes in the old log. To read them, about 3,900 of the deleted lines would be needed again. The total would then be about 34,300. It is avoidable if the last old versions save a whole state at every start. Not tested.
- **A small fault of the trial, not of the deletion:** a device with 12 tasks joins an account with 10. Today, "use the account" is preselected. With field sync nothing is, because the dialog doesn't know how much the account has. Test: `supersync-first-sync-choice.spec.ts:110`.
- **I made two mistakes that a test and the compiler caught:** the archive was no longer written in one piece, and a helper of the Android widget was gone.

## Before anyone could delete it for real, in this order

1. Decide about files: move them, drop them, or live with two engines.
2. Finish the move and prove it with many shapes of accounts, old devices included.
3. Decide how an app reads rows written by a newer version. Not solved yet.
4. Bring back reminders on Android, and decide about version 16.
5. Write field sync's own tests, from the situations in the deleted ones.
6. Renew the server's tools: size report, recovering a user.
7. Release both engines with the old one as the way back. Servers first, then apps.
8. Set the oldest app version that may sync, and wait until hardly anybody is below it.
9. Delete the old tables on the server, after a last copy.
10. Delete today's engine, in slices like here.

## How to repeat the numbers

`count-lines.py <commit> out.csv` counts one commit: `6104ba7bb7`, `f8d84c40f5` (before) or `2d7f5118af` (after). The `-lines` file has them side by side, file by file. The days: `bench-days.mjs out.jsonl light:10+5 work:10+6 heavy:5+2 travel:5+3 week:1-5 restore:1-4 ahead:1-4 evening:1-4 subtask:1-4 --engines=field`, once in each commit, each with its own server. The speed: `bench-scale.mjs out.jsonl 1000,10000`. Results are in the `-days`, `-speed`, `-rules` and `-tests-cut` files.

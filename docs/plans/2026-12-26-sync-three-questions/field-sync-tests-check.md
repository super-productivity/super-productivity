# Can we rely on our tests for the switch to field sync?

**Not yet.** Today's end-to-end tests don't notice a single one of the known faults. The new checks notice most new faults, but not enough of them: 14 of 20, twice, where the line asked for 18. The holes that this showed are closed since, but nobody has measured that with new faults. For the move itself, the comparison and the accounts are ready. The move isn't built yet, so they were played by way of a backup.

Measured on 2026-12-29, with invented accounts on a test server.

## The four lines

| Line                                                                         | Result                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Faults get noticed:** 18 of 20 planted ones, and every one that loses data | **Missed twice.** First round: 14 of 20, and 5 of the 9 that lose data. Second round, with new faults by somebody else: 14 of 20, and 11 of the 15 that lose data                                                                                         |
| **The move:** accounts of three versions, one comparison, 19 kinds of data   | **Met, by way of a backup.** 14 of 14 accounts from v18.14.0, v19.1.0 and v20.4.0 came through whole, with changes that were never sent, and back again. The comparison noticed all 66 planted differences in the 19 kinds of data, without a false alarm |
| **The old tests:** all sorted, the 131 failures read                         | **@@LINE3@@**                                                                                                                                                                                                                                             |
| **What stays invisible:** listed                                             | **Done,** see [below](#what-none-of-our-tests-can-see)                                                                                                                                                                                                    |

By the rule that was set before, no volunteers get the new sync until the first line is met once, with 20 new faults by somebody who knows neither the checks nor these forty.

## Who notices a fault

Two reviews had found 26 faults in field sync by reading and trying. 15 of them are repaired; I put those back one by one. The other 11 weren't repaired in the build that I measured, so for them I only know whether something turned red because of them.

| Kind of test                                                                 | Notices, of 26 | How long           |
| ---------------------------------------------------------------------------- | -------------- | ------------------ |
| Today's end-to-end tests (@@PARTS@@)                                         | 0              | @@E2ETIME@@        |
| The 67 played days                                                           | 0              | not measured       |
| The 51 known days                                                            | 4              | 21 minutes of play |
| The referee's 12 random days                                                 | 1              | 9 minutes of play  |
| Pairs of actions (every 12th), the server's own tests, 40 random row changes | 0              |                    |
| The simulation                                                               | 0 ¹            | 5 minutes          |
| The trial's own browser tests                                                | 0 ¹            | 5 minutes          |
| **All of them together**                                                     | **5**          |                    |
| **With the new checks**                                                      | **11** ²       | **3.5 minutes**    |

¹ Without tests that were written for exactly that fault. With them, the simulation notices 1 and the browser tests 7.
² For one of the 11, I wrote the scene and knew the fault.

The new checks don't play single scenes. They change every field of every kind of data, let the server and a small model of it answer the same questions, play random days and compare them with what was written last, and look at everything that the app does by itself. Each of these checks was seen to turn red.

**The six that nobody noticed in the second round:**

| What a person would see                                                                                     | Loses data |
| ----------------------------------------------------------------------------------------------------------- | ---------- |
| Archived tasks are missing for good if the app was closed during its big first sync                         | yes        |
| The running stopwatch of a habit stops whenever something arrives                                           | yes        |
| A device that was away for long, and has changes of its own, gets only the first thousand of what it missed | yes        |
| A new device lacks a part of an account with many long notes                                                | yes        |
| After a password change that broke off, the account has entries under two passwords                         | no         |
| Sync fails for good after an event with a very long id was taken over as a task                             | no         |

**On the way, 14 real faults of field sync turned up,** none of them planted. Four were repaired on the same day (1, 7, 8 and 11). The [list](../../../tools/field-sync/checks/findings/README.md) says how to see each one, and whether v20.4.0 does the same.

## Today's tests: help or ballast?

@@OLD@@

As long as Dropbox, WebDAV and the others keep today's sync, 412 of the 945 have to stay anyway: 220 for files, and 192 for SuperSync that check code which files use too. 272 of them look inside today's engine. They take about 4.5 of the 11.5 hours that all tests add up to (partly estimated).

## The move

- **Whole accounts:** the only difference is one old reminder of v18.14.0 that isn't kept.
- **By way of a backup, separate changes are lost.** If two devices both have something that was never sent, a person is asked which one to keep, and the other one's changes stay in a backup on that device. That goes for a device that comes back after weeks and for one that stays with the old version, too. So a backup is a way for volunteers, but not for everybody.
- **Two devices at the same moment:** the data of one is gone, and nobody is asked (3 of 3). The move has to rule that out.
- **The six scenes wait for the move:** once it's built, `WAY=update` plays them with it.

## What has to be green

| When                            | What                                                                                                                     | How long                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| **With every change**           | The eight checks (seven new ones and the server's own tests), after a build of one minute, and the unit tests            | about 5 minutes                      |
| **Before volunteers**           | Also an hour of random days, the 51 known days, the trial's 19 browser tests, and the first line met with 20 new faults  | about 2 hours, without the 20 faults |
| **Before a date for everybody** | Also the 14 accounts and six scenes with the real move, data from before v17, and today's tests after they are rewritten | a night                              |

Random days don't come out the same each time: about 1 in 200 still finds something. That's their job, but a red one needs somebody to look.

## What none of our tests can see

| What                                                                                | What could cover it                                                                |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Real phones: the system closes the app, takes its storage, or keeps it from syncing | The maintainer's 30 days, then volunteers with an iPhone and with Android          |
| Real accounts at Dropbox and OneDrive                                               | They stay with today's sync at first. Later, volunteers                            |
| The desktop app with field sync                                                     | A few of the browser tests, played in it                                           |
| Data from before v17                                                                | An account made with such a version. By reading, the trial's start skips that step |
| Many people at once on the server, and a server that is restored                    | A load test, and the self-test's test of a restored server                         |
| Months of use                                                                       | The volunteers' diaries                                                            |
| Whether people understand the questions that the app asks                           | Watching somebody                                                                  |

## To repeat it

`tools/field-sync/checks/all.mjs` runs the eight checks; its first lines say how to make the build. `tools/field-sync/faults/plant.mjs` puts the faults into a second checkout, and `FAULTS=<name>` switches one on. `e2e/move` has the accounts and scenes, `tools/field-sync/move/planted.mjs` the planted differences. The raw results lie beside this page: [who notices what](field-sync-tests-who-notices.csv), [the 40 planted faults](field-sync-tests-planted.csv), [the old tests](field-sync-tests-old-tests.csv) and [by file](field-sync-tests-old-files.csv), [their failures](field-sync-tests-failures.csv), [the move](field-sync-tests-move.csv).

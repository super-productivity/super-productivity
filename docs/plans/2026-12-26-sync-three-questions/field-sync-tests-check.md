# Can we rely on our tests for the switch to field sync?

**Not yet.** Today's end-to-end tests don't notice a single one of the known faults. The new checks notice most new faults, but not enough of them: 14 of 20, twice, where the line asked for 18. The holes that this showed are closed since, but nobody has measured that with new faults. For the move itself, the comparison and the accounts are ready. The move isn't built yet, so they were played by way of a backup.

Measured on 2026-12-29, with invented accounts on a test server. The faults were planted into the engine as it was during the day.

## The four lines

| Line                                                                         | Result                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Faults get noticed:** 18 of 20 planted ones, and every one that loses data | **Missed twice.** First round: 14 of 20, and 5 of the 9 that lose data. Second round, with new faults by somebody else: 14 of 20, and 11 of the 15 that lose data                                                                                         |
| **The move:** accounts of three versions, one comparison, 19 kinds of data   | **Met, by way of a backup.** 14 of 14 accounts from v18.14.0, v19.1.0 and v20.4.0 came through whole, with changes that were never sent, and back again. The comparison noticed all 66 planted differences in the 19 kinds of data, without a false alarm |
| **The old tests:** all sorted, the 131 failures read                         | **Met.** All 945 are sorted. Instead of the 131 failures I read all that come up now: 285 failed runs of 149 tests. Two new faults were among them, and both are played                                                                                   |
| **What stays invisible:** listed                                             | **Done,** see [below](#what-none-of-our-tests-can-see)                                                                                                                                                                                                    |

By the rule that was set before, no volunteers get the new sync until the first line is met once, with 20 new faults by somebody who knows neither the checks nor these forty.

## Who notices a fault

Two reviews had found 26 faults in field sync by reading and trying. 15 of them are repaired; I put those back one by one. The other 11 weren't repaired in the build that I measured, so for them I only know whether something turned red because of them.

| Kind of test                                                                 | Notices, of 26 | How long                       |
| ---------------------------------------------------------------------------- | -------------- | ------------------------------ |
| Today's end-to-end tests (6 of 12 parts, 191 runs)                           | 0              | about 3 hours for all 12 parts |
| The 67 played days                                                           | 0              | not measured                   |
| The 51 known days                                                            | 4              | 21 minutes of play             |
| The referee's 12 random days                                                 | 1              | 9 minutes of play              |
| Pairs of actions (every 12th), the server's own tests, 40 random row changes | 0              |                                |
| The simulation                                                               | 0 ¹            | 5 minutes                      |
| The trial's own browser tests                                                | 0 ¹            | 5 minutes                      |
| **All of them together**                                                     | **5**          |                                |
| **With the new checks**                                                      | **11** ²       | **3.5 minutes**                |

¹ Without tests that were written for exactly that fault. With them, the simulation notices 1 and the browser tests 7.
² For one of the 11, I wrote the scene and knew the fault.

**The six that nobody noticed in the second round:**

| What a person would see                                                                                     | Loses data |
| ----------------------------------------------------------------------------------------------------------- | ---------- |
| Archived tasks are missing for good if the app was closed during its big first sync                         | yes        |
| The running stopwatch of a habit stops whenever something arrives                                           | yes        |
| A device that was away for long, and has changes of its own, gets only the first thousand of what it missed | yes        |
| A new device lacks a part of an account with many long notes                                                | yes        |
| After a password change that broke off, the account has entries under two passwords                         | no         |
| Sync fails for good after an event with a very long id was taken over as a task                             | no         |

**On the way, 16 real faults of field sync turned up,** none of them planted. Eight were repaired on the same day. Of the other eight, numbers 6 and 15 lose something that a person did, and 14 loses the data of one device; v20.4.0 does 14, too. The [list](../../../tools/field-sync/checks/findings/README.md) says how to see each one, and whether v20.4.0 does the same.

## Today's tests: help or ballast?

**In one sentence:** 509 of today's 945 sync tests help with the switch, because they can go along as they are and show that the app still does what a person expects; 380 are only in the way (244 to rewrite, 136 to drop), and 56 expect something that changes on purpose. But the ones that go along are no guard against faults of field sync: they noticed none of the 26.

I sorted them by reading, and corrected the verdict where a run showed something else. To rewrite are about 12,600 lines, to drop about 8,400. Most of the failed runs stop before their scene begins, because the test looks inside today's engine. They say nothing for or against field sync. **Two things for the maintainer to decide:** a restored backup is mixed with what the device had not heard of yet, and nobody is asked; and a habit that two devices create with a count keeps only one of the counts.

As long as Dropbox, WebDAV and the others keep today's sync, 412 of the 945 have to stay anyway: 220 for files, and 192 for SuperSync that check code which files use too. 272 of them look inside today's engine. They take about 4.5 of the 11.5 hours that all tests add up to (partly estimated).

## The move

- **Whole accounts:** the only difference is one old reminder of v18.14.0 that isn't kept.
- **By way of a backup, separate changes are lost.** If two devices both have something that was never sent, a person is asked which one to keep, and the other one's changes stay in a backup on that device. That goes for a device that comes back after weeks and for one that stays with the old version, too. So a backup is a way for volunteers, but not for everybody.
- **Two devices at the same moment:** the data of one is gone, and nobody is asked (every time). Each had brought its data as a backup. v20.4.0 does the same (2 of 2). The move has to rule that out.
- **The six scenes wait for the move:** once it's built, `WAY=update` plays them with it.

## What has to be green

| When                            | What                                                                                                                     | How long                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| **With every change**           | The eight checks (seven new ones and the server's own tests), after a build of one minute, and the unit tests            | about 5 minutes                      |
| **Before volunteers**           | Also an hour of random days, the 51 known days, the trial's 20 browser tests, and the first line met with 20 new faults  | about 2 hours, without the 20 faults |
| **Before a date for everybody** | Also the 14 accounts and six scenes with the real move, data from before v17, and today's tests after they are rewritten | a night                              |

**Random days aren't quiet yet.** On the newest state, 4 of 707 are red, all of them among the 330 that send three rows at a time. The causes are open, and one may be the check's own mistake. So about 4 in 10 runs with every change would be red. Until the four are cleared up, that run needs fixed days that are green, and the random ones belong into the night.

## What none of our tests can see

| What                                                                                                                                                                                                                                                                                                          | What could cover it                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Large accounts in use. The session for the move found a fault there: with 20,008 archived tasks, a device can end up with an empty archive, because it saves while it is still loading. Small accounts are done too soon for that. Only the test of the accounts has a large one, and that came through whole | Random days with an account of that size                                           |
| Real phones: the system closes the app, takes its storage, or keeps it from syncing                                                                                                                                                                                                                           | The maintainer's 30 days, then volunteers with an iPhone and with Android          |
| Real accounts at Dropbox and OneDrive                                                                                                                                                                                                                                                                         | They stay with today's sync at first. Later, volunteers                            |
| The desktop app with field sync                                                                                                                                                                                                                                                                               | A few of the browser tests, played in it                                           |
| Data from before v17                                                                                                                                                                                                                                                                                          | An account made with such a version. By reading, the trial's start skips that step |
| Many people at once on the server, and a server that is restored                                                                                                                                                                                                                                              | A load test, and the self-test's test of a restored server                         |
| Months of use                                                                                                                                                                                                                                                                                                 | The volunteers' diaries                                                            |
| Whether people understand the questions that the app asks                                                                                                                                                                                                                                                     | Watching somebody                                                                  |

## To repeat it

`tools/field-sync/checks/all.mjs` runs the eight checks; its first lines say how to make the build. `tools/field-sync/faults/plant.mjs` puts the faults into a second checkout, and `FAULTS=<name>` switches one on. `e2e/move` has the accounts and scenes, `tools/field-sync/move/planted.mjs` the planted differences. The raw results lie beside this page: [who notices what](field-sync-tests-who-notices.csv), [the 40 planted faults](field-sync-tests-planted.csv), [the old tests](field-sync-tests-old-tests.csv) and [by file](field-sync-tests-old-files.csv), [their failures](field-sync-tests-failures.csv), [the move](field-sync-tests-move.csv).

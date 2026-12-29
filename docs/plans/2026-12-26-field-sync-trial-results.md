# Field sync: results of the trial

> **Status: Measured on 2026-12-26,** no decision yet. What was built and why:
> [the plan](2026-12-26-field-sync-trial.md). How to try it:
> [`tools/field-sync/README.md`](../../tools/field-sync/README.md).

## In short

- **Fewer mistakes.** Of 67 scripted days in the running app, the new engine got 1
  wrong, a small one. Today's sync got 21 wrong, and 13 once two fixes that are waiting
  are in it (#12927 and #12930). The days were picked so that devices cross more often
  than in real life.
- **A review then found 11 faults** that those days don't contain, mostly around the
  archive and around replacing a whole account. All are fixed, with five more rules. See [After the review](#after-the-review).
- **As fast in everyday use,** and a third of the processor time on the server.
- **Worse:** setting up a large account, storage on the device and on the server
  for a new account, and starting within seconds of a change with 10,000 tasks.
- **Neither stop condition of the plan is met.**
- **Not proven:** real people over weeks. The Android app was built, but never ran
  on a phone.

## After the review

[The review](2026-12-26-field-sync-trial-review.md) looked for lost data in the first
version (5096569). All numbers in this section are from after the fixes.

### What was behind the faults

- **Whether a subtask is archived was stored on its parent** (1, 3 and 11). Now every
  archived task says so itself, and a subtask names the task it was archived with. The
  code that looked it up in another row is gone, on disk and in memory.
- **Replacing an account took several steps** (5 and 6). Now the server collects the
  rows and swaps them all at once when the last one is there. Until then, every device
  goes on with the old account and the old password.
- **The others had a cause of their own:**
  - 2: whether a task may have a subtask is looked up one step and no further. That is
    the rule from the plan for nested tasks.
  - 4: `check()` marked rows as "on disk" that were somewhere else. It doesn't mark
    any more.
  - 7: a habit keeps a day with a 0.
  - 9: an engine behind the page "App is already open" waits until the first tab is
    closed. That needs HTTPS or `localhost`.
  - 10: breaks that are missing in the store don't mean that there were none.
- **8 needed something from the app:** only the screen knows whether somebody tapped or
  typed. #12927 adds that to the action. It is in master now and was merged into this
  branch.
- **One more fault came up while testing:** a task that had lost its parent was archived
  and restored by itself, and later went back under that parent. A task that somebody
  archives, restores or gives a subtask is now a main task for good.

### How it was tested again

| Test                                                        | Before the fixes        | After              |
| ----------------------------------------------------------- | ----------------------- | ------------------ |
| The scenes of the review for 1 to 9, in browsers            | 1 to 8 failed           | all 9 pass         |
| New kind of day, "tidy", in the app                         | 10 of 10 wrong          | 0 of 24            |
| The same with lost answers or an account from an older copy | not run                 | 1 of 16, see below |
| The 67 days from below                                      | 1 wrong                 | the same 1         |
| 25 days offline each, reviewer's harness                    | 8 of 30 stay different  | 0 of 40            |
| Random short sequences, reviewer's harness                  | 7 kinds of fault in 150 | 0 of 1,200         |
| Changes during a sync, save or start, with kills            | 1 of 30                 | 0 of 40            |

- **Today's end-to-end tests** that check what a person sees, on the new engine: 178 pass,
  1 is skipped, 4 didn't run, 22 fail. 19 of the 22 failed before too and are explained
  below. The other 3 expect a certain order when two devices put something in the same
  place at the same time. Which of these fail changes from run to run; the devices agree
  with each other.
- **The normal build:** only the name of a database that it never opens has changed in its
  code. The server's tests pass.
- **A "tidy" day** has finished tasks that are archived one by one, restored tasks, tasks
  that become subtasks, an avoided habit, and an often offline phone. Three days in four
  begin with a crossing that the review had found: two tasks put into each other, a
  subtask added to an archived task, a restored task with a subtask.
- **In the first version, 5 of the 10 days were wrong even without counting the habit.**
- **Today's sync gets 18 of the 24 wrong,** but that is mainly because of the crossings
  the script builds on purpose. Of the 6 days without one, it gets 2 wrong.
- **The wrong day with an older copy:** the server had lost the plan of one device, so the
  other one moved the task without knowing about it. Both changes are kept. On a single
  device, the later one clears the plan.

### Speed

With 10,000 tasks and twice as many archived ones, one measurement:

|                                | Today  | First version | Now     |
| ------------------------------ | ------ | ------------- | ------- |
| Start                          | 0.99 s | 0.56 s        | 0.68 s  |
| Start right after a change     | 0.94 s | 2.03 s        | 1.94 s  |
| Memory                         | 47 MB  | 60 MB         | 60 MB   |
| Change a title: page busy      | 18 ms  | 24 ms         | 26 ms   |
| Add a task: page busy          | 28 ms  | 80 ms         | 86 ms   |
| A tracked second: page busy    | 50 ms  | 69 ms         | 66 ms   |
| First upload of a full account | 5.2 s  | 20.9 s        | 19.0 s  |
| Storage on the device          | 2.6 MB | 24.7 MB       | 24.8 MB |

The fixes made nothing noticeably slower. The differences between the last two columns are
no bigger than those between two runs. "Today" is from the same run as "Now".

### What can't be repeated from the repository alone

- **Everything was measured before #12927 was merged,** except the browser test for 8. The
  merge changes nothing for the new engine but the taps. The player of the days now counts
  a habit the way the app does since then.
- **Raw results** of all days, speed and browser test runs were on the machine of the trial.
- **"Today, with both fixes":** a local build of master with #12927 and #12930, and a player
  that sends the new field of #12927.
- **What counts as wrong:** the tool also prints the order of lists, the start and end of
  work and leftover reminders. They were taken out afterwards, by a small script.
- **The first version on the "tidy" days:** a local build of the old engine with the new
  days. 12 were started, 2 were cut off by a time limit and are left out.
- **Lines of code** were counted by hand with shell commands, and **why a browser test fails**
  was judged by reading.

### What is still open there

- **A tab that is closed in the middle of a sync** was not tested in a browser.
- **A subtask that another device added stays in the archive** if it was archived there
  and its task is restored by somebody who hasn't seen it. Nothing is lost, but it isn't
  back with the others.
- **A replaced account needs its space twice** on the server while the new rows arrive.
  Leftovers of a replacement that broke off are cleared after a day at the earliest.
- **While a device takes a long time to send its data,** what others write to the old
  account is thrown away with it, if somebody chose "use this device's data". After a
  change of the password nothing is lost: they send it again.
- The harness of the review is in `tools/field-sync/review`. It is not part of any
  automatic test run.
- Accounts and data from before the fixes aren't read any more.

## Right result

Two or three browsers per day, the real server, real encryption, a real restart
where the script says so. At the end, every device and a new one are compared with
the same day done on one device without sync.

"Wrong" means that a task, date, note, count or tracked time is wrong on a device, or
differs between devices. The order of lists and the start and end of work don't count.
A day that crashed would count as wrong; there was none.

| Day                                                | Today, on master | Today, with both fixes | New engine |
| -------------------------------------------------- | ---------------- | ---------------------- | ---------- |
| Light                                              | 1 of 15          | 0 of 15                | 0 of 15    |
| Working                                            | 2 of 16          | 0 of 16                | 0 of 16    |
| Heavy                                              | 1 of 7           | 0 of 7                 | 0 of 7     |
| Travel: three devices, bad network                 | 4 of 8           | 3 of 8                 | 1 of 8     |
| Whole week                                         | 4 of 5           | 1 of 5                 | 0 of 5     |
| A backup is restored                               | 3 of 4           | 3 of 4                 | 0 of 4     |
| Next copy of a repeating task finished early       | 0 of 4           | 0 of 4                 | 0 of 4     |
| Planned offline in the evening, started elsewhere  | 3 of 4           | 3 of 4                 | 0 of 4     |
| Subtask changed offline, parent archived elsewhere | 3 of 4           | 3 of 4                 | 0 of 4     |

- **These are not rates for real life.** 10 of the 15 light days, for example, are
  days on which two devices touched the same thing without knowing. That is 8% of
  the generated light days.
- **The new engine's wrong day:** one device shows an old sum in a parent's estimate
  until the next change to a subtask. The app works it out itself in both engines.
- **With both fixes, light, working and heavy days are right with today's sync too.**
  What stays wrong are bad networks, restored backups, one of the weeks, and two
  situations that the script builds on purpose.
- On 31 of the 67 days, today's sync on master left the devices different from each
  other, on 23 of them only in the order of a list.
- On three days all engines keep a reminder that the single device had dropped. That
  is not counted.
- With a planted fault (whole rows win instead of fields), all 6 of 6 days came out
  wrong. So the comparison does notice mistakes. This fault does more damage than one
  winner per entry would, so it says nothing about what merging by field is worth.

### Pairs and random rows

The days contain no sections, folders, boards, settings or deleted projects. The
simulation tests these with every pair of actions at the same time, and with random
rows of actions:

- **4,322 runs of all pairs:** 80 lose the later change, 34 show time on another task,
  16 differ in order, 8 lose something with what it was in. The prototype
  has exactly the same numbers.
- **120 random rows:** 13 lose the later change, the same as the prototype.
- **New since the prototype, not a loss:** a project or tag that is deleted on one
  device and changed later on another comes back with its work sessions. The check
  expects it to come back without them (14 of the runs; the prototype had 8 such
  differences).

### Faults

| What happens                                     | Today's sync wrong | New engine wrong |
| ------------------------------------------------ | ------------------ | ---------------- |
| 15% of the answers get lost                      | 3 of 13            | 0 of 13          |
| The tab is closed in the middle of a sync        | not measured       | not measured     |
| The account goes back to an older copy at midday | 13 of 13           | 0 of 13          |
| One device's clock is 20 minutes ahead           | 3 of 7             | 0 of 7           |

- Measured on master, without the two fixes.
- **Corrected:** an earlier version gave 3 of 13 and 0 of 13 for a tab that is closed in
  the middle of a sync. The code for this fault never got into the tool, so those were
  ordinary days. The same mistake was in the first count of the "tidy" days with faults
  (1 of 24, of which 8 were ordinary). What was tested with an app that is killed at any
  moment is the harness of the review, in Node and not in a browser.
- **Older copy:** for today's sync this is a [known
  limitation](../../packages/super-sync-server/docs/backup-and-recovery.md), and there is a
  step for the operator ("Change counter after either restore"). The 13 of 13 were measured
  without that step, so they don't show how a restore by the book ends. The new engine
  needs no such step.
- The older copy was put back while the server kept running. A real restore also
  restarts it, which wasn't tested.
- With the wrong clock, the start and end of work are 20 minutes off with both
  engines. That is not counted.

### Today's end-to-end tests

- **205 tests that check what a person sees:** 177 pass, 1 is skipped and 4 didn't
  run. Of the 23 that failed, 2 showed a missing part ("Recently deleted", now
  fixed) and 1 was a timeout that passes when repeated. The other 20 are explained:
  - they expect one side to win where the new engine keeps both: tags, settings,
    skipped days of a repeating task, counts, a task renamed while it is archived
  - they expect a subtask that was changed later to go with its deleted parent
  - they expect the app's automatic plan for today to beat a person's plan
  - they look inside today's engine
- **255 tests that mostly look inside today's engine:** 131 fail, as expected. I
  grouped them by cause and followed up what looked like a real fault. I did not
  study each one.
- **The normal build** behaves as before: 23,514 specs that depend on changed files pass
  (8,277 of them also in the Los Angeles time zone), 16 of today's end-to-end sync tests
  that use the changed test helpers pass, and nothing of the new engine is in its files.

## Cost

### Per day

Average of the same days. Sizes are what goes over the wire, headers included.

| Day     | Requests: today / new | Up: today / new | Down: today / new | New rows on the server | Database growth |
| ------- | --------------------- | --------------- | ----------------- | ---------------------- | --------------- |
| Light   | 27 / 26               | 36 / 41 KB      | 48 / 46 KB        | 25 / 8                 | 17 / 5 KB       |
| Working | 83 / 81               | 138 / 129 KB    | 200 / 123 KB      | 131 / 16               | 96 / 12 KB      |
| Heavy   | 151 / 148             | 274 / 251 KB    | 404 / 216 KB      | 280 / 28               | 209 / 21 KB     |
| Week    | 202 / 193             | 379 / 342 KB    | 551 / 295 KB      | 395 / 70               | 288 / 41 KB     |

**Server:** 0.96 s of processor time per working day instead of 2.84 s (server and
database, four days, measured alone).

### By number of tasks

Production build, one measurement per size, on a shared cloud machine. Twice as many
archived tasks on top. Times are medians. Differences of a few milliseconds say little.

|                                         | 300: today / new | 1,000: today / new | 10,000: today / new |
| --------------------------------------- | ---------------- | ------------------ | ------------------- |
| Start                                   | 0.60 / 0.51 s    | 0.66 / 0.58 s      | 0.96 / 0.56 s       |
| Start right after a change              | 0.60 / 0.58 s    | 0.53 / 0.76 s      | **0.96 / 2.03 s**   |
| New device, from signing in to the data | 2.4 / 1.4 s      | 3.1 / 3.0 s        | 11.8 / 11.7 s       |
| Its download                            | 0.6 / 0.9 MB     | 1.7 / 2.9 MB       | **16.5 / 28.9 MB**  |
| First upload of a full account          | 0.9 / 1.4 s      | 1.5 / 2.7 s        | **5.9 / 20.9 s**    |
| Change a title: page busy               | 5 / 7 ms         | 6 / 10 ms          | 29 / 24 ms          |
| Add a task: page busy                   | 9 / 11 ms        | 11 / 17 ms         | **42 / 80 ms**      |
| A tracked second: page busy             | 12 / 18 ms       | 18 / 27 ms         | 60 / 69 ms          |
| Sync 150 changes                        | 1.4 / 0.1 s      | 1.2 / 0.1 s        | 2.7 / 0.1 s         |
| Sync without news                       | 75 / 27 ms       | 92 / 35 ms         | 651 / 34 ms         |
| Change visible on the other device      | 2.8 / 2.7 s      | 2.9 / 2.7 s        | 4.0 / 3.4 s         |
| Storage on the device                   | 0.5 / 1.2 MB     | 0.7 / 3.0 MB       | **2.6 / 24.7 MB**   |
| Memory                                  | 32 / 33 MB       | 33 / 35 MB         | 47 / 60 MB          |
| Database, new account                   | 0.5 / 0.7 MB     | 1.7 / 2.3 MB       | 16.4 / 22.7 MB      |

- Most of the time until the other device shows a change is a pause of two seconds
  that the app makes before it sends.
- The slow start only happens when the app is closed within about four seconds of a
  change. Then the state is built from the rows.

## How much code

Without tests, comments and empty lines:

| Part                                             | Today                              | New engine       |
| ------------------------------------------------ | ---------------------------------- | ---------------- |
| Kernel, field rules, capturing, reading          | in the lines below                 | 2,150            |
| The rest in the app                              | 32,300 (`op-log`) + 7,100 (`imex`) | 1,800, see below |
| Shared package (`sync-core`, without encryption) | 2,350                              | 0                |
| Server                                           | 7,000                              | 370              |
| Providers (`op-log` and package)                 | 9,850                              | uses today's     |
| Encryption (`op-log` and package)                | 1,100                              | uses today's     |
| Diary, measuring, checks                         | –                                  | 550              |

- **The two columns can't be compared directly.** The new engine only does SuperSync,
  and it still uses today's dialogs, timers, status and WebSocket.
- **How much could go** was not worked out line by line. The parts that the new engine
  replaces are mainly `op-log/sync` (17,100), `persistence` (6,100), `validation`
  (3,700), `apply` (1,600) and `capture` (900). Some of that stays, for example what
  the file providers need until they have moved too.
- **Existing files:** 22 were changed, including build settings and the server. In the
  app, most changes mark what the app does by itself (`automatic-action.ts`). The marks
  do nothing in the normal app.

## Rules that had to be added

To the first 16 in the plan, each with the case that needed it. There were 23 rules before
the review and there are **28** now. The last five are new; the one about archived tasks
replaces a part of rule 4. The agreed limit was that the list stops growing at 23, so
**it was missed.**

| Rule                                                                                 | Case                                                                              |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| What is counted is a person's, also without a command: tracked seconds and habits    | A habit counted up lost against an older deletion                                 |
| Before news are shown, the seconds that are being tracked go into the rows           | They were gone as soon as something arrived                                       |
| What the app deletes by itself gets a stamp right after the newest one it has seen   | A change it had not seen has to bring the entry back                              |
| A habit that is created with a count sets it                                         | A plugin creates the same habit on two devices, and it was counted twice          |
| Work sessions go with their project or tag                                           | They came back without it                                                         |
| Keeping one device's data for the whole account removes what the account had besides | "Keep this device's data" did not reach the other device                          |
| Archiving brings nothing back, like folding and sorting                              | Travel day 803: a task deleted on one device and archived later on another stayed |
| An archived task says so itself, a subtask with the name of its task                 | Findings 1, 3 and 11 of the review                                                |
| Whether a task may have a subtask is looked up one step and no further               | Finding 2                                                                         |
| What only a main task can do makes it one for good                                   | A restored task went back under a parent it had lost                              |
| A habit keeps a day with a 0                                                         | Finding 7                                                                         |
| An account is replaced in one step                                                   | Findings 5 and 6                                                                  |

**Before the self-test, five more:** there are **33** now.

| Rule                                                                                              | Case                                                                                                                    | What it costs                                                                                              |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A running timer only brings a deleted task back if it went on for a minute after the deletion     | The timer goes on until the deletion arrives, and undid it                                                              | Up to a minute of tracked time goes with the deleted task                                                  |
| A task that gets a parent loses an old mark as archived                                           | Back under its old parent, the task was in the archive again                                                            | Nothing known                                                                                              |
| What a newer app wrote stays as it is: unknown fields, and unknown parts of a field that is known | An older app wiped them with a change, a restored backup or "use this device's data"                                    | A backup restored in the older app doesn't remove them. After an update, the state is worked out anew once |
| A settings section that not every account has is only shown if the account has it                 | The old account's note for the daily summary stayed after a move to another one                                         | Nothing known                                                                                              |
| What only the archive on the disk lacks was not deleted. It is written there again                | The app was closed while a large archive arrived. It stayed empty, and compressing it there deleted it for every device | An archived task that somebody takes out of the database by hand comes back                                |

How an account that was replaced as a whole is taken over is now one step, and no new rule:
first all pages are fetched, then they are taken in and shown at once. If the connection breaks
before the last page, the next sync fetches all of them again.

Taking the account's data in place of one's own works the same way now, with the archive in one
write. A question to the server is also limited by size, no longer only by 1,000 rows. And the
old rule that a time only counts with its own day got an addition: where a device in another
time zone shows another day for that time, it writes both again when it changes the plan.

How wrong a clock is, a device learns from the server's time. A phone can stop the app between
the question and the answer, for hours. So a known error stays as long as the answer allows it.

If a task is dragged onto one with time of its own, the app drops that time. Field sync notes it
as a minus on the dragged task. Is the other task archived elsewhere meanwhile, the minus isn't
read any more: no time below zero is shown, and the archived task keeps its time.

The minute in the first rule is only for tasks and work sessions. A tap on a habit that was
deleted elsewhere brings the habit back.

A device that sets or changes the password replaces the account only if nobody else has written
since its last sync. The server checks that. A device that has only seen the account empty is
asked, like a new one, once somebody else has filled it.

Two more things a device now remembers: when seconds were last tracked, because they are only
written down later, and how wrong its clock was, until the server says it again after a start.

A task that comes back, by undoing or out of the archive, is shown right away as its row has it,
with its section or a plan that another device made meanwhile. The same goes for an estimate that
an assistant writes to a task with subtasks: it counts nowhere, because the sum of the subtasks does.

The other repairs apply rules that were there. An example: a task that lost its last subtask
gets an estimate of its own again, and that is the app's doing, not a person's.

**Known and left as they are:**

- A task under a task that is itself a subtask elsewhere is shown in the wrong place until the
  next change arrives.
- The start and end of work can differ between devices: if the end is corrected by hand while
  another device starts to track, and after a backup is restored.
- Less than a minute on a task that was deleted elsewhere just before goes with the task. That is
  on purpose, see the first rule in the table above.
- While time is tracked on a subtask, the estimate of its task is only right again after the next
  change.
- If the account is full, a sync by hand or by the timer says nothing. Nothing is lost.
- If the app is killed in the moment in which a deletion is undone, the section on that device
  lacks the task until the next change arrives from elsewhere.
- A hidden field `subTasks` stays on some tasks that were archived or restored.
- A link to a repeating task that was deleted together with its project stays on one device
  until the next start.

## What the running app showed that the simulation didn't

All fixed.

| Fault                                                                         | Found by                                      |
| ----------------------------------------------------------------------------- | --------------------------------------------- |
| Tracked seconds gone when news arrive                                         | Scripted days in the app                      |
| Subtasks of an archived parent in the Inbox, or missing from the archive      | Scripted days in the app                      |
| Work sessions gone after closing the app soon after a change                  | Scripted weeks in the app                     |
| Slow start after a sync with 10,000 tasks                                     | Speed measurement                             |
| A habit counted up lost against an older deletion                             | Today's end-to-end tests                      |
| Stamps with a fraction of a millisecond beat all others, if the clock was off | Today's end-to-end tests, only now and then   |
| "My day starts at 04:00" ignored when it was set on another device            | Today's end-to-end tests                      |
| Tracking stayed on the parent when another device added the first subtask     | Today's end-to-end tests                      |
| Two accounts mixed when switching to one that is in use                       | Today's end-to-end tests                      |
| "Keep this device's data" did not reach the other device                      | Today's end-to-end tests                      |
| No check mark after a sync                                                    | Today's end-to-end tests                      |
| No new password possible on a device without the old one                      | Today's end-to-end tests                      |
| "Delete all data" left the rows on the server                                 | Today's end-to-end tests                      |
| "Recently deleted" without what other devices deleted                         | Today's end-to-end tests, overlooked at first |

These are 14 faults in an engine that had passed the simulation. Most sit where the
simulation has nothing: storage, restarts, timing, dialogs and accounts. **The simulated
days say something about the rules, not about the app around them.** The review found 11
more, and the days had missed them because nobody in them did these things. More faults
are likely.

## What is worse than today

- The **bold** numbers above.
- **A restored backup drops less:** what another device changed and hadn't sent yet
  stays. Today it is dropped on purpose.
- **Deleting a project or tag** loses against a later change to it on another device.
  Today the deletion wins (decision 7).
- **Without a log** it is harder to say afterwards what happened. The diary helps, but
  only if it was switched on before.
- The question which side to keep doesn't know how many tasks the account has, so it
  preselects nothing on a device with many tasks.

## What is missing before an account could switch

- Moving an existing account, and what devices with an old version see. The trial left
  both out.
- File providers: Dropbox, WebDAV, OneDrive, a folder.
- A phone in daily use, iOS, and several people for a few weeks with the diary on.
- A faster first upload, smaller rows, and a start that survives closing the app early.
- Marks for what still counts as a person's although the app does it: polled backlog
  imports, plugins, two-way sync with issue providers.
- Limits, monitoring and a restore plan for the new tables on the server.

## What would have to change in the rules

Only if it is adopted. Nothing was changed.

- **`AGENTS.md` / `CLAUDE.md`, sync rules:** 1, 3 and 6 lose their sync reason and
  become "mark what the app does by itself". 7 describes another behaviour for
  imports. 8 (vector clocks) and 12 to 14 (conflict paths, the fail-closed stop) go.
  10 and 11 become "a new field needs a line in `field-rules.ts`", which the compiler
  already asks for. 4, 5, 9, 15 and 16 stay.
- **`ARCHITECTURE-DECISIONS.md`:** 8 and 10 would be replaced, 7 changes, 4 and 11 need
  a look.
- **Elsewhere:** D2 in the protocol change options, and "no per-field timestamps" in
  "Make sync boring".

## Found in today's sync

- An account that goes back to an older copy on the server: a known limitation, see
  [Faults](#faults).
- Lost habit counts and changes around the archive came up again. #12927 and #12930 fix
  most of them: 13 wrong days instead of 21.
- **Known and accepted since #12927:** if a habit is renamed on one device and counted on
  another, the devices can keep different names. With the new engine both changes arrive.
- **"Planned in the evening, started elsewhere":** the app's own plan for today beat the
  date a person had chosen, on 3 of 4 days.

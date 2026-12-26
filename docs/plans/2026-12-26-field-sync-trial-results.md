# Field sync: results of the trial

> **Status: Measured on 2026-12-26,** no decision yet. What was built and why:
> [the plan](2026-12-26-field-sync-trial.md). How to try it:
> [`tools/field-sync/README.md`](../../tools/field-sync/README.md).

## In short

- **Fewer mistakes.** In 67 scripted days in the running app, the new engine ended
  with the right result on all 67. Today's sync got 22 of them wrong. The days were
  picked so that devices cross more often than in real life.
- **As fast in everyday use,** and a third of the processor time on the server.
- **Worse:** setting up a large account, storage on the device and on the server
  for a new account, and starting within seconds of a change with 10,000 tasks.
- **Neither stop condition of the plan is met.**
- **Not proven:** real people over weeks. The Android app was built, but never ran
  on a phone.

## Right result

Two or three browsers per day, the real server, real encryption, a real restart
where the script says so. At the end, every device and a new one are compared with
the same day done on one device without sync.

"Wrong" means that a task, date, note, count or tracked time is wrong on at least
one device. The order of lists doesn't count here.

| Day                                                | Today's sync wrong | New engine wrong |
| -------------------------------------------------- | ------------------ | ---------------- |
| Light                                              | 1 of 15            | 0 of 15          |
| Working                                            | 2 of 16            | 0 of 16          |
| Heavy                                              | 1 of 7             | 0 of 7           |
| Travel: three devices, bad network                 | 5 of 8             | 0 of 8           |
| Whole week                                         | 4 of 5             | 0 of 5           |
| A backup is restored                               | 3 of 4             | 0 of 4           |
| Next copy of a repeating task finished early       | 0 of 4             | 0 of 4           |
| Planned offline in the evening, started elsewhere  | 3 of 4             | 0 of 4           |
| Subtask changed offline, parent archived elsewhere | 3 of 4             | 0 of 4           |

- **These are not rates for real life.** 10 of the 15 light days, for example, are
  days on which two devices touched the same thing without knowing. That is 8% of
  the generated light days.
- Some of the wrong days of today's sync are lost habit counts, which #12927 is
  about, and tasks around the archive (#12930).
- On 31 of the 67 days, today's sync left the devices different from each other, on 23
  of them only in the order of a list. With the new engine this was 1 day: a parent's
  estimate that the app only sums up again at the next change.
- On three days both engines keep a reminder that the single device had dropped.
  That is the same for both and not counted.
- With a planted fault (whole rows win instead of fields), all 6 of 6 days came out
  wrong. So the comparison does notice mistakes.
- **The simulation** on the final code: 0 of 44 days damaged. Of a sample of 110 pairs
  of actions made at the same time, 4 lose the later change, the same number as in the
  prototype.

### Faults

| What happens                                      | Today's sync wrong | New engine wrong |
| ------------------------------------------------- | ------------------ | ---------------- |
| 15% of the answers get lost                       | 3 of 13            | 0 of 13          |
| 15% of the syncs: the tab is closed in the middle | 3 of 13            | 0 of 13          |
| The account goes back to an older copy at midday  | 13 of 13           | 0 of 13          |
| One device's clock is 20 minutes ahead            | 3 of 7             | 0 of 7           |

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

Without comments and empty lines:

- **New engine:** about 3,800 lines in the app, of which the field rules, capturing
  and reading are half, and about 310 on the server.
- **Today:** 37,000 in `src/app/op-log`, and 10,000 in `sync-core` and the server's
  sync folder. This includes the file providers, which the trial left out, and parts
  that the trial still uses: dialogs, timers, status, the WebSocket.
- **Existing files:** 22 were changed, including build settings and the server. In the
  app, most changes mark what the app does by itself
  (`automatic-action.ts`). The marks do nothing there.

## Rules that had to be added

To the 16 in the plan:

1. **What is counted is a person's,** also without a command: tracked seconds and
   habits. Everything else that changes without a command counts as automatic.
2. **Before news are shown, the seconds that are being tracked go into the rows.**
3. **What the app deletes by itself** gets a stamp right after the newest one it has
   seen, so that a change it doesn't know brings the entry back.
4. **A habit that is created with a count sets it.** A plugin may create the same one
   on two devices.
5. **Work sessions go with their project or tag.**
6. **Keeping one device's data for the whole account** removes what the account had
   and that device didn't. What nobody has sent yet stays.
7. **Stamps are whole milliseconds.** After the clock was set right, they could have a
   fraction, and then they beat every other stamp.

## What the running app showed that the simulation didn't

All fixed: tracked seconds gone when news arrive; a habit
counted up that lost against an older deletion; stamps with a fraction; subtasks of
an archived parent in the Inbox, or missing from the archive; work sessions gone after
a restart; "my day starts at 04:00" ignored when set elsewhere; tracking that stayed on
the parent after another device added the first subtask; two accounts mixed when
switching; no check mark after a sync; a password that couldn't be changed on a device
without the old one; "Recently deleted" without what other devices deleted.

That is a dozen faults in an engine that had passed the simulation. More are likely.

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

- **An account that goes back to an older copy on the server** left the devices
  different and with wrong data on all 13 days, without a message. See the limit of the
  test above. It needs its own reproduction with a real restore.
- Lost habit counts and changes around the archive came up again (#12927, #12930).
- **"Planned in the evening, started elsewhere":** the app's own plan for today beat the
  date a person had chosen, on 3 of 4 days.

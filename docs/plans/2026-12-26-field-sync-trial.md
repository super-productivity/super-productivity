# Field sync: build a trial

> **Status: Measured,** as a trial on a branch
> ([results](2026-12-26-field-sync-trial-results.md)). It is not a decision to
> replace today's sync.
>
> **Owner:** @johannesjo. **Tracking:** sync tracker
> [#10393](https://github.com/super-productivity/super-productivity/issues/10393).
>
> **What decides:** [five tests](2026-12-26-field-sync-tests.md), agreed on 2026-12-26.
>
> **Last verified against the code:** 2026-12-26 (master `6104ba7`).
>
> **Completion or removal condition:** delete this note once the trial has been
> measured and the decision that follows from it is recorded.

## The idea

Today a change travels as an operation, and every device replays the operations
of the others. With field sync, every entry (a task, a project, a habit) is one
row, and every field in it is a cell with a stamp: `[stamp, value]`. Where two
devices meet, the newer cell wins. Nothing is replayed, and there is no conflict
to resolve.

In a simulation of ordinary days this lost nothing ([results](#what-to-compare-with)).
The trial shows whether that holds in the real app, with real storage, encryption
and a real server, and what it costs.

## What belongs to it

**In:** SuperSync only. Capturing, storing, sending, receiving, showing,
encryption, and the server's part. New accounts on a test server that start from
a backup.

**Out:** file providers, moving existing accounts, locking out old versions,
deleting today's engine.

**Always:**

- The normal build behaves exactly as today. The new engine is off unless the
  build or the start command asks for it.
- It keeps its data apart from today's data and never talks to a production
  server.
- No new packages in the root `package.json`, no bump of
  `CURRENT_SCHEMA_VERSION`.

The trial goes against four written decisions, on this branch only: decisions 8
and 10 in [`ARCHITECTURE-DECISIONS.md`](../../ARCHITECTURE-DECISIONS.md), D2 in
the [protocol change options](../sync-and-op-log/protocol-change-options.md), and
"no per-field timestamps" in ["Make sync boring"](2026-11-09-make-sync-boring.md).
They stay as they are until the trial has an answer.

## What is there already

This was the state before the trial. The kernel, the field rules and the three steps
in `cells-bridge.ts` have moved to `src/app/field-sync/core/`, where the app and the
tests share them.

All of it is test code in `src/app/op-log/testing/integration/sync-fuzz/`. It
runs the app's real reducers.

| File                          | What it does                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `cells-kernel.ts`             | Stamps, merging, counters, places in lists, the local store and the sync loop. No dependencies, knows nothing of the app |
| `cells-schema.ts`             | One rule per field for all 19 parts of the app state. A new field without a rule doesn't compile                         |
| `cells-bridge.ts`             | `flatten` (state to cells), `capture` (what a change writes), `project` (rows to state)                                  |
| `cells-transports.ts`         | The server as a model in memory, plus two file formats that the trial doesn't need                                       |
| `days-*.ts`, `days-tools/`    | Ordinary days for one person with several devices, and how much gets lost                                                |
| `pairs-*.ts`, `mix-engine.ts` | Every pair of actions at the same time, and random rows of actions                                                       |
| `days-tools/server/`          | The server's one table and one request on a real Postgres, with crashes and lost answers                                 |
| `days-tools/start/`           | Start time from rows and from a saved state                                                                              |

`cells-defect.ts` switches off one rule at a time. That shows that the tests
notice when it is missing.

`days-tools/hosted/`, `days-tools/server-report/` and `e2e/old-versions/` belong to
other questions. The trial doesn't need them.

Ordinary days, whole weeks and restored backups:

```bash
node --experimental-strip-types src/app/op-log/testing/integration/sync-fuzz/days-tools/run.ts light:20+6 work:20+6 week:4+0 restore:6+0 --engines "today server,new server+rules"
```

Pairs and random rows:

```bash
node --experimental-strip-types src/app/op-log/testing/integration/sync-fuzz/pairs-tools/run.ts --part 1/40 --engines "today server,new server+rules"
```

```bash
node --experimental-strip-types src/app/op-log/testing/integration/sync-fuzz/pairs-tools/run.ts --mix 1-20 --engines "new server+rules"
```

The top of each `run.ts` explains the other options.

## The rules

Without rules 1 to 14 something goes wrong in the tests, except for rule 8, where
it was only a choice. Rules 15 and 17 come from measurements. The code is the
exact version; these are the reasons.

**Who wins**

1. **What the app writes by itself never beats a person.** An entry that the app
   adds, such as the day's repeating tasks, gets the lowest stamp of all, and so
   do defaults nobody has touched. A change that the app makes to an existing
   cell gets a stamp directly after the one it replaces (`Clock.after`). The same
   goes for side effects of a command. Without this rule, the new engine damaged
   about as many days as today's.
2. **What can be worked out isn't synced:** lists, total time, a parent's
   estimate.

**Deleting and archiving**

3. **An archived task reads as done and without a plan,** whatever another device
   changed meanwhile. Subtasks keep their own state (#11754).
4. **The mark of a deletion sits on the task or project itself and names what went
   with it,** one cell per name (`gone/…`), so that the marks of two devices add up.
   What was moved out or changed later stays. **Every archived task says so itself,**
   a subtask with the name of the task it was archived with. Once it is somewhere
   else, that mark is not about it any more.
5. **Links to something deleted are ignored, not cleared.** If the tag comes back,
   so do its links.
6. **Folding, sorting or archiving never brings something back** (`view/…`, `pos/…`,
   `archived`).

**Places**

7. **A place names what it is in:** the section, folder or board. The backlog mark
   names its project.
8. **Moving a task to a project and putting it under another task are one choice.**
   The later one counts. A task that is shown as a main task becomes one for good
   when somebody archives or restores it by itself, or gives it a subtask.
9. **If two folders are put into each other, the newer move counts.** Two tasks that
   are put into each other are both main tasks: whether a task may have a subtask is
   looked up one step and no further, as in the plan for nested tasks.

**Plans, numbers and settings**

10. **A plan is three cells: day, time and reminder.** A time only counts on its
    day, a reminder only for its time.
11. **Counting adds to the device's own share** (`time/<day>/<device>`,
    `count/<day>/<device>`). **A number somebody types in sets a new base** for
    what was shown at that moment. A habit keeps a day with a 0: a habit to avoid
    starts there.
12. **Time tracked on a task stays there** when the task gets subtasks, and is
    only shown on the first one.
13. **Settings are stored one by one,** not as a block.

**Storing and sending**

14. **The server keeps one row per entry with a version** and refuses a write that
    is based on an older one. Without that check, devices ended up different.
15. **A saved state sits beside the rows,** for a fast start.
16. **An account is replaced in one step.** Until the last row has arrived, everybody
    goes on with what was there.
17. **Whole rows are sent, not only the changed cells.** The server can't merge
    what it can't read.

## What the tests told the engine, and the app doesn't yet

Two app states can't show everything about a change. The tests passed the rest
along, so the app has to provide it for its actions:

1. **Did a person do this, or the app?** Today only the plan for a new day is
   marked (`automatic-day-plan-actions.ts`). The day's repeating tasks aren't, and
   neither is the plan for today that starting the timer adds.
2. **Which fields does the command mean?** Planning a task for today counts, even
   if it was planned for today before. And turning a subtask into a main task means
   the parent, not the plan that goes with it (`namesOf` in `pairs-engine.ts`).
3. **Was a number counted or typed in?** (rule 11)

## What the prototype doesn't have

- **Storage.** The rows are in memory. They need IndexedDB, written in the same
  transaction as the saved state, and a check that survives a crash in between.
- **Capturing only what changed.** The prototype compares whole states after every
  action. The state is immutable, so comparing references per entry is enough. It
  runs on every action, and time tracking dispatches one per second.
- **Showing news** without replaying effects, also while somebody types, drags or
  tracks time.
- **The archive.** Thousands of archived tasks shouldn't sit in memory as rows.
- **The server for real:** sign-in, limits, the WebSocket that tells other devices,
  and a test for each. New endpoints beside today's, switched off by default.
- **Encryption** as in today's sync. The server sees an ID, a version and a size
  per row, nothing else.
- **The device's clock.** A clock that is a day ahead wins for a day. Setting it by
  the server's time prevents that.
- **Four safeguards that today's sync has for a reason:**
  - the banner that names a task whose title or note lost against another device (#8694)
  - the safety copy before another device replaces all data (#8107)
  - the refusal of changes encrypted with an old password (#8730)
  - the check that keeps a new device's example tasks out of an existing account (#7985)

## Steps

Each step ends with something that runs.

1. **One thin line through everything:** tasks, projects and tags, from the click to
   the server and back, encrypted. **Done when** an end-to-end test with two
   browsers and a local SuperSync server passes: both change the same task without
   having seen each other (title here; note, tracked time and "done" there), one of
   them offline and restarted in between. Afterwards both and a newly joined third
   device show all changes.
2. **All 19 parts of the state,** the archive, restoring a backup, starting from a
   backup, and the marks for automatic changes. **Done when** the SuperSync
   end-to-end tests that only check what a person sees run on the new engine, and
   every failure is fixed or explained.
3. **Measure** both engines in the same app.
4. **A kit for real use:** one command each for the server, the browser and the
   desktop, and a debug build for Android with its own app ID. Each device keeps a
   local diary of its actions. Merged by time and replayed on one device without
   sync, the diaries show what should have come out. Today's local operation log may
   already be that diary.
5. **A report:** what holds, what is worse than today, which rules were added, how
   much code it is, and what is still missing before an account could switch.

## What to measure

| What          | How                                                                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Right result  | The scripted days in the running app with two or three browsers, both engines, judged like in the simulation                                  |
| Faults        | The tab closed in the middle of a sync (not measured, see the results), answers that get lost, the server restarted or restored from a backup |
| Speed         | From a change on one device until the other shows it                                                                                          |
| Traffic       | Requests and bytes per day, up and down                                                                                                       |
| Start         | With 300, 1,000 and 10,000 tasks                                                                                                              |
| New device    | From signing in until the data is there, with 1,000 and 10,000 tasks                                                                          |
| On the device | Time per action and per tracked second, storage, memory                                                                                       |
| On the server | Processor time and database size per account and day                                                                                          |

### What to compare with

From the simulation. "Damaged" means that a task, date, count, note or tracked
time is wrong on at least one device at the end.

| Day                                                 | Today's sync | New engine |
| --------------------------------------------------- | ------------ | ---------- |
| Light: 15 actions                                   | 0.8%         | 0%         |
| Working: 41 actions, 2 h tracked                    | 4.0%         | 0%         |
| Heavy: 68 actions, 4.5 h tracked                    | 2.3%         | 0%         |
| Travel: 3 devices, bad network                      | 41%          | 0.6%       |
| Whole week                                          | 5.7%         | 0%         |
| Whole week, phone without a network for 2 to 4 days | 61%          | 0%         |

- **Traffic:** as many requests as today and nearly the same upload, 61 KB per
  working day. If tracked time gets its own row, it is 49 KB.
- **Server:** 17 new rows on a working day, instead of 132 operations.
- **Start with 10,000 tasks:** 36 ms from a saved state, 700 ms from the rows.

These days were invented by the same author as the engine, and the rules were
found with them. So a fault in the running app says more than a clean run here.

## When to stop

- An everyday case loses data, and no simple rule helps.
- Starting the app or typing gets noticeably slower, and nothing helps.

Then write down why, and leave the code on the branch.

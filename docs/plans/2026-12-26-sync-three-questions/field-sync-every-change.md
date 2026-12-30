# Every change against every other one: how many faults are left

30 December 2026. Two devices each do one thing, neither knows of the other, then both sync. Field sync as at `90ee1be6c7`, nothing in it was changed. Every pair ran in both orders of sending, with both syncs and the same judge.

**All four lines are met. The second one only just:** it allows five causes, and there are five. Two more cases are open to argument. Whoever counts one of them gets six.

| Line           | Allowed                               | Result                                                                                             |          |
| -------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------- | -------- |
| Complete       | Every change that the app sends       | 114 kinds, 304 entries, 8,310 pairs. [What is left out, and why](field-sync-every-change-kinds.md) | Met      |
| Few causes     | 5 that make field sync worse          | 5, or up to 7 with the open cases                                                                  | Just met |
| None is grave  | No stop, no difference, no whole loss | None in 8,310 pairs. Today's sync: devices differ in 1,396 pairs, it stops or asks in 37           | Met      |
| Clearly better | A quarter as many wrong pairs (529)   | 59                                                                                                 | Met      |

| Wrong pairs                              | Today's sync | Field sync |
| ---------------------------------------- | ------------ | ---------- |
| All 8,310                                | 2,117 (25%)  | 59 (0.7%)  |
| The 6,113 with an entry that was missing | 1,458 (24%)  | 57 (0.9%)  |

**The five causes.** Each was seen in the running app as well.

| What happens                                                                                                          | What a person sees with field sync                                                           | Today's sync                          | Pairs |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------- | ----- |
| **Snooze:** one moves or unplans an appointment, the other snoozes it                                                 | The move is lost. In three pairs, a day without a time or reminder, which neither device had | Loses the move, too, but keeps a time | 8     |
| **Last subtask:** it's deleted, or the archive is compressed, on one device, and something happens to it on the other | Its time counts twice, also if both compress. Or the parent keeps its time and estimate      | Right in about half of the runs       | 13    |
| **Typed numbers:** a duration in a title, a habit set to zero, breaks                                                 | Both numbers are added up: 20 and 25 minutes give 40. A habit reset on both shows -2         | Mostly keeps the later one            | 14    |
| **Start or end of a day** corrected on both                                                                           | The earlier start and the later end stay, not the last correction                            | Keeps the later one                   | 2     |
| **Archived subtask** gets another time, the other deletes its project                                                 | The subtask stays in the archive alone                                                       | It's gone                             | 1     |

**Open to argument, not counted:**

- **Deadline (12 pairs).** Moving it on one device is lost if the other snoozes or dismisses its reminder. In the simulation, today's sync gets the same pairs wrong. In the app, it got seven of these runs right, but only because the app planned the task by itself in between. With the task planned beforehand, all 32 runs were wrong, 16 with each sync.
- **An undo brings more back (2 pairs).** One deletes a project or a task, the other deletes a subtask of it and undoes that. With field sync the subtask is back, with its parent. With today's sync it's gone.

The other 7 of the 59 aren't worse than today's sync, or harmless: an attachment after an undo, a task taken out of the archive while its project is deleted, "tomorrow" beside "tomorrow at 10", and rounding a subtask that moves.

**How far to trust it**

- **It counts causes by reading the code.** "Typed numbers" is one function with three missing cases. Whoever calls that three causes gets seven.
- **The judge was wrong at first, in both directions.** Taking back every change once showed five blind spots. Switching off rules of field sync showed two more. After the run, I made it milder where it was unfair, and played the 2,190 pairs that were red with either sync again, with both. I read every red pair of field sync, but only 40 of today's. About four of those are debatable.
- **The app agrees.** All 61 pairs that were still red with field sync ran there with both syncs, plus 12 of today's. The verdict was the same in 249 of 268 runs. Of the other 19, eight come from what the app does by itself, seven are the deadline, and in four field sync had the same wrong time, which the judge let pass there.
- **One pair more** belongs to the last subtask, but isn't in the 59: the time ends up on the wrong task, and the sum of the day is right.
- **Three old entries were corrected,** because the app sends something else today.

**What it can't see:** anything with three steps, an update, a lost connection, and whether anybody is told. The order of lists and the tracked start and end of work are noted, but don't count as wrong. "Stop all habits" isn't there, because it doesn't sync.

**Found on the way:** today's sync can bring a deleted board back without its columns. And by the code, rounding the time of archived tasks isn't synced at all, with either sync.

Raw results: [every pair, order and sync](field-sync-every-change-raw/pairs.csv), and [the runs in the app](field-sync-every-change-raw/in-the-app.csv). To play them again: `pairs-tools/run.ts` in `src/app/op-log/testing/integration/sync-fuzz/`, and `tools/field-sync/pairs-in-app.mjs`.

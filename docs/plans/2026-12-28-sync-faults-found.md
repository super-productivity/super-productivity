# Faults of today's sync that the evaluation came across

> **Status: Open list, 2026-12-28.** Split off from [the evaluation of another sync](2026-12-26-sync-three-questions/README.md), because the maintainer wants fixing and deciding kept apart. A session of its own looks after this list, and asks the maintainer itself.
>
> **The rule:** a fault of the sync gets fixed if somebody noticed it in real use, or if a newer version broke it. Everything else becomes an issue with the label `parked` ([fix intake](../sync-and-op-log/contributor-sync-model.md#fix-intake--evidence-before-a-fix)). Faults of security and privacy are exempt.
>
> **Removal condition:** delete once every entry is an issue, fixed or dropped.

What stays in the evaluation, because it bears on the decision: the [everyday losses while one device is offline](2026-12-26-sync-three-questions/README.md#found-on-the-way), and the count of the fixes at the end of January.

## Somebody may have noticed it

- **Finished tasks that stay open on the phone, with no message:** [#11184](https://github.com/super-productivity/super-productivity/issues/11184) from October, "repeatedly over time". In a test, a clash with "add to Today" did the same. Since then, four fixes went into it, each for another combination ([#11884](https://github.com/super-productivity/super-productivity/pull/11884), [#12036](https://github.com/super-productivity/super-productivity/pull/12036), [#12222](https://github.com/super-productivity/super-productivity/pull/12222), [#12281](https://github.com/super-productivity/super-productivity/pull/12281)). Two more combinations are among the [everyday losses](2026-12-26-sync-three-questions/README.md#found-on-the-way): somebody finishes a task or a subtask, and later the other device, which hasn't seen that, gives it a deadline or moves the subtask. The person hasn't confirmed the cause. **If a clash is the cause, tell the lead session of the evaluation:** then at least one person was hurt by one.

## It may concern privacy

- **Assistants on the desktop,** three things in released versions, found by the session on the desktop MCP:
  - With a calendar that logs work sessions, an assistant that may add and track tasks can get text into it: it names a task, then tracks it. That only matters if others see that calendar.
  - If the day starts later than midnight, `create_task` reads a time before that start as the night before. The app reads it as the night after.
  - An assistant can start tracking although time tracking is switched off.

## Nobody has reported it

- **Notes, over Dropbox, WebDAV and other files:** with three devices, a change to a task's notes can be lost if the answer to an upload gets lost. Found by the reviewer of [#12952](https://github.com/super-productivity/super-productivity/pull/12952) in random runs, before and after that fix. The cause isn't traced.
- **Sync that stops:** with both fixes, today's sync still stopped after 40 of 4,322 pairs of changes in the simulation. The simpler log never did. Found by its session, not looked into.
- **SuperSync:** if an account goes back to an older copy on the server, the devices stay different. Found by the field sync trial on all 13 days that tried it.
- **Repeating tasks:** a finished one is open again if another device adds the same day's task later and tracks time on it. Found by the MCP trial, with an ordinary second device too, like the next two.
- **Today:** if somebody plans a subtask within 2 seconds of a sync, and its parent is already in Today, both stay in the list until it changes again. The MCP trial played it with an assistant. That a click of a person does the same is read from the code.
- **Time:** if a task is archived elsewhere while it is being tracked, the last seconds are lost (3 in the test).
- **Lists:** after two devices changed the same project, subtasks or plan, the order and the planner's list for tomorrow can stay different.
- **A change that goes out twice:** `getUnsynced()` in `operation-log-store.service.ts` asks for the last number first and reads the rows afterwards. A change that is written in between is in its list twice from then on. The server refuses the second one, and no harm was seen. Found by the simpler log's session with today's end-to-end tests, and confirmed by reading the code.
- **The rest of the everyday losses:** the referee's 13 scenes with one device offline, [listed in the evaluation](2026-12-26-sync-three-questions/README.md#found-on-the-way), played with the released v20.4.0, too. In 8 of them, the devices never agree again.

## Decided

- **The fix for archived tasks is dropped.** The maintainer decided that on 2026-12-28. [#12944](https://github.com/super-productivity/super-productivity/pull/12944) is closed, and [#12930](https://github.com/super-productivity/super-productivity/issues/12930) has the label `parked`. The branch `claude/sync-archive-keeps-edits-12930` and its tests stay. If somebody reports lost changes on an archived task, start there, and with the [66 tests of the last review](../../src/app/op-log/testing/integration/sync-fuzz/archive-fix-review.integration.spec.ts): `master` passes them all, and 40 fail with the fix. The two worst cases:
  - One device writes a newer title or note and archives the task. The other one has an older text that it hasn't sent yet, and before that it sent a change which the first one hasn't seen. The older text ends up everywhere, mostly without a notice.
  - One device corrects a day from 20 to 25 minutes. The other one tracks an hour more and archives. The hour is gone everywhere. Without the fix, only the 5 minutes are.

  It would have saved far more than it lost: of 1,560 tracked times in random runs full of such crossings, 483 are lost without it and 52 with it, 4 of these only with it. But nobody has reported the fault, each of the three reviews found something new, and it adds almost 600 lines for good.

- **Dropbox, WebDAV and other files:** if the answer to an upload gets lost, another device with a change of its own can stop syncing ("Reducer checkpoint requires pending remote operation"). Found by the session on the habit fix. Now [#12947](https://github.com/super-productivity/super-productivity/issues/12947). Fixed with [#12952](https://github.com/super-productivity/super-productivity/pull/12952), merged on 2026-12-27 and in no release yet. Any kind of change can set it off, not only reordered habits. Released versions have the fault since v19.2.0 at the latest, and nobody has reported it. The maintainer asked for this fix on 2026-12-26, so it is an exception from the new limit. The test days were played without it. On the 99 days over WebDAV no answer gets lost, so their numbers stand. Only the 80 WebDAV days with lost answers in the simpler log's report may look better for today's sync now. _Its end-to-end test fails in the newer WebDAV format, because it waits for a file that is only written in the older one. That came up in the full tests of the archive fix. The app is right there: a run on plain `master` fails the same way, and with the right file the test passes in both formats. Repaired in [#12969](https://github.com/super-productivity/super-productivity/pull/12969), merged on 2026-12-28._
- **Habits:** if one device renames a habit while another one counts it, the devices can keep different titles or icons. The maintainer accepted this with the habit fix.

## Tests and nightly runs

- **A test that doesn't do what its title says:** `webdav-time-delta-upload-retry.spec.ts` wants to lose the answer to an upload of the sync file. But it cuts the first upload of any file, and that is the backup. The sync file itself never reaches the server. Found by the reviewer of [#12969](https://github.com/super-productivity/super-productivity/pull/12969), only by reading.
- **The nightly test run was at its time limit.** The last of its six SuperSync parts took 38 minutes on 2026-12-21 and 47 on 2026-12-27, and it gets cut off after 50. That happened on `master` on 2026-12-26, and in both full runs of the archive fix. The tests that are left then have no result, and nothing says which ones they are. [#12971](https://github.com/super-productivity/super-productivity/pull/12971) splits the suite into eight parts, so the longest should take about 35 minutes. It is merged since 2026-12-28. In that night's run, all eight finished in 24 to 39 minutes, without a failure. The other end-to-end tests run in one job, which takes 40 to 58 of its 60 minutes. That one isn't changed.
- **A test that fails when it runs at 11:59 PM:** two tests in `e2e/tests/task-detail/task-detail.spec.ts` set a task's time to 11:59 PM and expect the shown time to change. It did fail that way once, and passed when it ran again. Found by the session on the habit fix. A time that differs from the current one would do.

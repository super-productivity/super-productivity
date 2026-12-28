# Faults of today's sync that the evaluation came across

> **Status: filed, 2026-12-28.** Taken over from [the evaluation of another sync](https://github.com/super-productivity/super-productivity/blob/claude/vibrant-ramanujan-g7hpaz/docs/plans/2026-12-28-sync-faults-found.md). The maintainer said yes on 2026-12-28. All issues and notes are posted, #13002, #12998 and #12999 are merged. #13000 is open.
>
> **The rule:** a sync fault gets fixed if somebody noticed it in real use, or if a newer version broke it. Everything else becomes an issue with the label `parked` ([fix intake](../sync-and-op-log/contributor-sync-model.md#fix-intake--evidence-before-a-fix)).
>
> **Removal condition:** delete this file once every entry is filed, fixed or dropped.

"Checked" means: played on `master` (`f75370e`) in the sync simulation, which runs the app's real reducers and sync code against a simulated server (SuperSync) and a simulated Dropbox folder. Only the crossing in "Fix" was also played on released versions here. The evaluation had played its 13 scenes in the running app, with v20.4.0 too.

## Fix: [#13002](https://github.com/super-productivity/super-productivity/pull/13002)

**[#11184](https://github.com/super-productivity/super-productivity/issues/11184), finished tasks that stay open on the phone.** The issue was closed with [#11884](https://github.com/super-productivity/super-productivity/pull/11884). The person hasn't answered since 29 October, so the cause on their devices isn't confirmed.

- **The two combinations on the list don't fit the report** (a deadline, or moving the subtask). They reopen the task everywhere, also on the desktop. In the report, the desktop and the file in Dropbox said "done", and only the phone and the iPad didn't.
- **Another one fits it exactly:** the desktop finishes a task. The phone, which hasn't seen that, then plans the same task for a time, and syncs first. Over Dropbox, the desktop and a newly installed device show it as done, the phone shows it as open, for good and without a message. Checked on `master` and v20.4.0. v19.3.1, the version in the report, also leaves the phone open (checked with SuperSync only).
- **Cause:** planning for a time sends a copy of the whole task as it was before. Sync reads that copy as if the phone had just set the task to "not done". So the desktop sends its change again without the "done", only with the time of finishing.
- **What it leaves:** the same with a snoozed reminder. Finishing also clears the reminder there, and that keeps the old path. "Done" is still lost if it is the older change: everywhere if the desktop syncs first, on the phone and on new devices if the phone does.
- **Asked the person:** Does it still happen with 20.3.0 or later on all devices? If so, had you set or snoozed a time for that task on the iPhone or iPad?

## Park: nine new issues

I found no report of any of them. Issues with a similar cause are named in the texts.

| #                                                                               | Fault                                                                                                             | Checked on `master`                                           |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [#12989](https://github.com/super-productivity/super-productivity/issues/12989) | An edit is lost if the other device changes the same task or project in another way                               | Yes, 8 scenes                                                 |
| [#12990](https://github.com/super-productivity/super-productivity/issues/12990) | A new task is in no list after two devices sorted the project                                                     | Yes                                                           |
| [#12991](https://github.com/super-productivity/super-productivity/issues/12991) | A task is gone if it was put under one that another device deleted                                                | Yes                                                           |
| [#12992](https://github.com/super-productivity/super-productivity/issues/12992) | Folders in the menu differ after one device renamed or deleted one                                                | Yes                                                           |
| [#12993](https://github.com/super-productivity/super-productivity/issues/12993) | Sync stops if two devices sort boards or sections, or one sorts and the other deletes                             | Yes. Issue providers and project notes only by the evaluation |
| [#12994](https://github.com/super-productivity/super-productivity/issues/12994) | A repeating task is deleted here and changed there                                                                | Yes, with a different result than in the app                  |
| [#12995](https://github.com/super-productivity/super-productivity/issues/12995) | A finished repeating task is open again, or its note is gone, if another device adds and uses the same day's copy | Yes                                                           |
| [#12996](https://github.com/super-productivity/super-productivity/issues/12996) | A subtask and its parent both stay in Today if planned right after a sync                                         | Only read                                                     |
| [#12997](https://github.com/super-productivity/super-productivity/issues/12997) | Work start and breaks of one device are lost if two devices track time on the same day                            | Yes                                                           |

## Notes on issues that exist, posted

- **[#11669](https://github.com/super-productivity/super-productivity/issues/11669):** it asks whether ordinary use can reach the stop of `updateTasks`. It can: somebody sets a later start of the day after midnight, and another device renames a task of that day. Checked. It has the label `parked` now.
- **[#12930](https://github.com/super-productivity/super-productivity/issues/12930):** the last seconds are also lost if a task is archived elsewhere while it is being tracked. Seen by the evaluation (3 seconds), not repeated here.
- **[#12733](https://github.com/super-productivity/super-productivity/issues/12733):** `getUnsynced()` can list a change twice if it is written during the read. Checked: 12 rows, 11 different ones. The server refuses the second one, and no harm was seen.
- **[#12038](https://github.com/super-productivity/super-productivity/issues/12038):** if the day starts after midnight, an assistant's `create_task` puts an early time on the night before, the add bar on the night after. Only read. The add bar was corrected in [#12012](https://github.com/super-productivity/super-productivity/issues/12012).

## Drop

- **Lost task notes with a lost upload answer, three devices.** No issue. In 120 random runs, each played with and without lost answers over Dropbox or WebDAV, the notes ended the same every time. A newer note can be lost, but it takes only two devices and no lost answer. That is in [#12989](https://github.com/super-productivity/super-productivity/issues/12989).
- **SuperSync goes back to an older copy:** known, in [#11481](https://github.com/super-productivity/super-productivity/issues/11481) and [#11467](https://github.com/super-productivity/super-productivity/issues/11467).
- **Different order of lists, and the planner's list for tomorrow:** known, in [#10381](https://github.com/super-productivity/super-productivity/issues/10381), [#10382](https://github.com/super-productivity/super-productivity/issues/10382) and [#12050](https://github.com/super-productivity/super-productivity/issues/12050).
- **An assistant can start tracking although time tracking is switched off:** it needs a permission of its own that says so. No harm.
- **The fix for archived tasks:** decided on 2026-12-28. [#12930](https://github.com/super-productivity/super-productivity/issues/12930) is parked. If somebody reports lost changes on an archived task, start with the branch `claude/sync-archive-keeps-edits-12930` and its 66 tests.

## Reports that may be about such a clash

- [#12973](https://github.com/super-productivity/super-productivity/issues/12973), 27 December: two tasks are planned for today on the phone and for a past day on the computer, and a checklist in the notes differs. No sync provider or version given yet. Differing days are known in [#12634](https://github.com/super-productivity/super-productivity/issues/12634). Nothing above explains the notes.

## Leftovers that aren't sync code

- **The test that cuts the wrong upload:** [#12998](https://github.com/super-productivity/super-productivity/pull/12998). It passes in both WebDAV formats, so it hid no fault.
- **The regular nightly suite in one job:** [#12999](https://github.com/super-productivity/super-productivity/pull/12999) splits it in two.
- **The wiki sentence** on assistants and calendars: [#13000](https://github.com/super-productivity/super-productivity/pull/13000).

_[#12997](https://github.com/super-productivity/super-productivity/issues/12997) came in later on 2026-12-28, from the session on the maintainer's own devices. [#10382](https://github.com/super-productivity/super-productivity/issues/10382) has one line on differing start and end times, but not on lost ones or on breaks._

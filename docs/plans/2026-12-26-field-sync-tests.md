# Field sync: the five tests

> **Status: Agreed.** The maintainer agreed to these tests on 2026-12-26, before any of their results were in. They decide whether field sync replaces today's sync. Changing one after its first result needs the maintainer.
>
> **Since the same evening:** field sync is one of three ways that [one plan](2026-12-26-sync-three-questions/README.md) compares. Test 1 goes on as part of it. Tests 3 to 5 wait until field sync has won there. _On 2026-12-29, the maintainer pulled them forward ([how](2026-12-26-sync-three-questions/README.md#field-sync-in-practice))._
>
> **Evidence so far:** [evaluation](2026-12-26-field-sync-evaluation/README.md), [trial plan](2026-12-26-field-sync-trial.md), [review of the trial](2026-12-26-field-sync-trial-review.md), [trial results](https://github.com/super-productivity/super-productivity/blob/claude/field-sync-trial/docs/plans/2026-12-26-field-sync-trial-results.md).

A yes needs all five. _Since 29 December, test 3 is no condition any more ([why](#when-to-stop))._ They run from the cheapest to the most expensive, and each of the first four can end the project before anyone spends a month on it.

| Test                                | Passed when                                                                                                                                                                     | Who                                            | State on 2026-12-26                                                                                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. The faults dry up                | A second independent review, after the 11 faults of the first one are fixed, finds no everyday case that loses data. The list of rules stops growing: it has 23 now, up from 16 | Sessions                                       | **Missed.** All 11 are fixed, but the fixes took the list from 23 to 28 rules. The second review found everyday cases again, four of them only with field sync. The maintainer decides what follows. _On 29 December, it's 32 rules_ |
| 2. Old versions can be stopped      | The maintainer can name a day from which old app versions no longer sync                                                                                                        | Maintainer, with `versions.sql`                | 18.3% of the devices were older than v19.2.0 on 11 November. The next reading was due on 6 December. On 28 December it was 6.4%. Of the accounts active in the last 7 days, 7.6% still had such a device                             |
| 3. Dropbox and WebDAV can move      | Two devices write at the same moment and nothing is lost, tested with real providers                                                                                            | A session, later with the maintainer's Dropbox | Passed on 29 December, except for a real account ([what came out](2026-12-26-sync-three-questions/README.md#field-sync-in-practice))                                                                                                 |
| 4. The maintainer's data on a phone | Their own backup goes in and comes out the same, and the app starts as fast as today                                                                                            | Maintainer, a session prepares it              | Never ran on a phone                                                                                                                                                                                                                 |
| 5. A month of real use              | 30 days on at least two devices, sometimes offline. The diary of the trial app shows nothing unexplained                                                                        | Maintainer                                     | Waits for 1 to 4                                                                                                                                                                                                                     |

## When to stop

- An everyday case loses data and no simple rule helps.
- The phone is clearly slower than today.
- ~~Dropbox and WebDAV can't move. Today's sync would have to stay for them, and most of the gain would be gone.~~ _The maintainer dropped this rule on 29 December. The storages had been measured by then, but test 3 itself had no result yet. SuperSync is enough for a start. Dropbox, WebDAV, OneDrive and folders keep today's sync in the same app and can follow later ([what that costs](2026-12-26-sync-three-questions/README.md#field-sync-in-practice)). The reason behind the rule still holds: as long as they need today's sync, hardly any of it can go._

What counts as an everyday case was not discussed. The strict reading applies until the maintainer says otherwise: two or three devices in normal use, including days offline, an app or tab that closes in the middle of a sync, and a clock that is off. Tampering and developer tools do not count.

## Before anyone else switches

A yes is a decision to go on, not to switch. These have to be written down first:

- the end date for old versions
- how long both run side by side
- by when Dropbox, WebDAV, OneDrive and folders follow, and what happens to them if they can't
- who deletes today's engine, and when
- how long an account can go back

The first real account that moves is the step without a way back, so it comes last.

## Decided on the same day

- **The fix for archived tasks** ([#12944](https://github.com/super-productivity/super-productivity/pull/12944)) goes ahead as a draft. If the full suites find a fault in it, it is dropped. _The suites found none, but its last review did on 2026-12-28, and the maintainer [dropped it](2026-12-26-sync-three-questions/README.md#the-archive-fix)._
- **Today's sync** only gets fixes for faults that someone noticed or that a newer version broke ([#12945](https://github.com/super-productivity/super-productivity/pull/12945)). The trial of field sync is exempt, because finding its faults is the point of test 1.

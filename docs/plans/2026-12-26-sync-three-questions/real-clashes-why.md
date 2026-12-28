# Why do real devices clash more often, and does anybody lose something?

> **Status: Report, 2026-12-28.** Round 6 of [the plan](README.md). The situations and how they are weighted were committed before they were played (`8902c3e`, `82d1b0c`, `9cb447d`). Two of the four mixes at the end came later, and say so.

## The answer

**Mostly the app itself makes the clashes, when a new day begins.** Two running devices make the day's copies of repeating tasks at the same moment, and both repair the order of Today. That looks like a clash on the server, and nothing is lost: 0 of 800 runs, on all three versions.

**But there is an everyday situation in which today's sync does lose work:** both devices have made the same copy without knowing of each other, and the person has used both. Then the copy that was used last replaces the other one, with its tracked time, its notes and its "finished". The simpler log and field sync lose nothing there.

**On days whose signs are like the real ones, about 20 in 1,000 go wrong with today's sync,** 2 with the simpler log and 1 with field sync. Nearly all of that comes from the travel days that I added to reach as many clashes over ordinary tasks as on the server, not from the new day. This is a rough guess, see [below](#days-like-the-real-ones).

## Where the clashes come from

When the day changes, a running app makes the day's copies within about a second. It doesn't ask the server first. After waking up it's the same if no sync starts within 2 seconds, and at a start if the first sync takes over 8 (`task-due.effects.ts`, `sync-trigger.service.ts`).

- **Seen in two running apps** with a real server ([check](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/clash-midnight.e2e.ts)), one run each: with 0, 1, 2 and 4 seconds between them, both make the copies, and the second one settles them. With 8 seconds, there's no clash.
- **Reported by users:** [#11871](https://github.com/super-productivity/super-productivity/issues/11871) found it on 4 of 10 nights, with the same content on both sides. [#11645](https://github.com/super-productivity/super-productivity/issues/11645) is the case of the computer that starts later.
- **"Only missing numbers"** has the same cause for people without repeating tasks: both apps store the order of Today, and one gives its version up.

## What each situation loses

160 runs each, in % of the runs, weighted by what people do with a copy (finish 20, track 15, note 11, plan 7). "Today" is the sync on `master`.

| Situation                                                                              | Today    | Simpler | Field | What the server shows   |
| -------------------------------------------------------------------------------------- | -------- | ------- | ----- | ----------------------- |
| Both on at midnight, a copy is used in the morning                                     | 0        | 0       | 0     | copy settled            |
| The same with ten repeating tasks                                                      | 0        | 0       | 0     | copy settled            |
| The same, but the copy is used within 30 seconds                                       | 0        | 0       | 0     | copy settled            |
| The same, one app is a hidden browser tab                                              | 0        | 0       | 0     | nothing in 9 of 10 runs |
| Both on at midnight, no repeating tasks                                                | 0        | 0       | 0     | only missing numbers    |
| B wakes up later, no repeating tasks                                                   | 0        | 0       | 0     | only missing numbers    |
| B wakes up later and makes its own copies, the person only used B's, or used one later | 0        | 0       | 0     | copy settled            |
| **B wakes up later, the person had used A's copy**                                     | **13.2** | 0       | 0     | copy settled            |
| **The same, and the person taps on B's copy before its first sync**                    | **51.8** | 0       | 0     | copy settled            |
| **The phone has no network in the morning, and the person uses both copies**           | **68.0** | 0       | 0     | half settled, half gaps |

- **The 13.2% are plans only:** all 40 plans for later are lost, and the devices stay different. Finished, tracked and noted: 0 of 120. That's [#12926](https://github.com/super-productivity/super-productivity/issues/12926).
- **The other two are one fault:** if both devices changed their copy, the later one wins as a whole. `editedSideOfDuplicateCreate` in `conflict-resolution.ts` says so in its comment. I found no issue for it. In the running app ([check](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/clash-both-used.e2e.ts)), a note on B wiped "finished" on A, and in a second run 10 tracked minutes, on both devices.
- **Played again with the app's own copies.** At first, my copies had no notes field; the app writes an empty note into each. One number changed: without a network, today's sync loses something in 94 of 160 runs, not 85. All nine new ones are time tracked on the phone that never leaves it, because the computer wrote a note on its copy. It makes no difference whether both copies have the same creation time, as in the app, or each its own.
- **These rates only count days on which the person did use the copy.** How often that happens, nobody knows. On 150 ordinary days with the waking case added, people had rarely planned a copy by then, and 2 days went wrong.

## Days like the real ones

750 single days from seed 50000 on (74% light, 20% work, 6% heavy), as they are and with one of the causes added, and 150 travel days. The shares come from the server's signs only, never from what goes wrong.

| Of 100 shared days        | Any sign | Ordinary task | Copy | Only missing | Wrong of 1,000: today | Simpler    | Field      |
| ------------------------- | -------- | ------------- | ---- | ------------ | --------------------- | ---------- | ---------- |
| **The server**            | 32.2     | 7.0           | 11.5 | 14.7         |                       |            |            |
| Midnight only             | 27.7     | 2.0           | 11.5 | 14.7         | 0 (0 to 5)            | 0 (0 to 5) | 0 (0 to 5) |
| Waking up only            | 27.7     | 2.0           | 11.5 | 14.7         | 2 (0 to 7)            | 0 (0 to 5) | 0 (0 to 5) |
| Midnight and travel days  | 30.5     | 7.0           | 11.5 | 14.7         | **21** (16 to 28)     | 2 (1 to 6) | 1 (0 to 5) |
| Waking up and travel days | 30.5     | 7.0           | 11.5 | 14.7         | **22** (17 to 29)     | 2 (1 to 6) | 1 (0 to 5) |

- **The first two mixes are too kind.** They have 2 clashes over ordinary tasks where the server has 7. I only saw that afterwards, and then added travel days until this sign fits as well (7 of 100 days). That's a choice: another cause for these clashes could do less harm, or more.
- **The extra clashes explain the signs, not the harm.** One shared day in 6 to 8 with a clash at the new day is enough for the numbers of the server. By themselves, they add 0 to 2 wrong days in 1,000.
- These days were played with my first copies, without the empty note. With the app's own, one more of the 150 travel days goes wrong with today's sync (43, not 42), and none more with the other two (3 simpler, 1 field).
- It's the kind of estimate that missed its test on 27 December. The range only covers chance, not a wrong mix.

## How often is a plan really lost?

**[`lost-plans.sql`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/lost-plans.sql) can be run.** It counts the shared days on which a task came back that somebody had moved to another day: one device moved the day's copy, another one had made the same copy without having seen the first one, and its version won. The line was: find at least 9 of 10 such days, and at most 1 in 10 of the named days may be fine.

| Played                                        | Days on which a moved task came back | Found | Named | Of these fine |
| --------------------------------------------- | ------------------------------------ | ----- | ----- | ------------- |
| The 770 days, rows of the released version    | 23                                   | 22    | 23    | 1             |
| The 750 days of round 6                       | 2                                    | 2     | 2     | 0             |
| **180 fresh days, not used to find the rule** | 14                                   | 14    | 15    | 1             |
| The scenes, built for this                    | 116                                  | 116   | 116   | 0             |

[Day by day](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/lost-plans-check.csv). The one that it misses is `travel 30036`: the task was moved after the other copy had arrived. If somebody moves it again afterwards, the day doesn't count.

**It holds with the app's own copies, too:** the scenes give the same 116 of 116, and the 150 travel days name the same days as before.

**It also holds on rows of the running app.** Of the 23 wake-up runs [below](#does-waking-up-really-lose-a-plan-and-would-asking-first-be-enough), it names all 7 that lost the plan and none of the 16 that kept it. For this, the rows of the evening before were moved back by a day: a new test account starts with an import, and the query leaves out the day of an import.

**Lost times stand apart, in the last line.** Snoozing or dismissing a reminder also changes the time, and the server can't tell that from a new time. Nobody does it on the played days, so that line is unchecked and never decides alone.

**Two numbers failed the line, so they aren't in the query:**

- _Changed in another way_ (finished, time, notes): on the 770 days it finds 0 of 8, and in the scenes 54 of 103, with 35 of 89 named ones fine. The server can't see whether the winning device had changed its copy, and often the lost change never reached it.
- _Ordinary tasks that had been given a date:_ it finds 5 of 24, and 39 of the 44 named ones were fine.

## Does waking up really lose a plan, and would asking first be enough?

**Yes, in the running app, and yes for waking up.** Two browsers, a real server, automatic sync, nobody presses sync ([check](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/clash-wake.e2e.ts), [results](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/clash-wake.csv)). B sleeps over the day change, with its connection cut. A makes the day's copy, and the person moves it to tomorrow. B wakes up, and its network comes back a little later. One run each:

| B's network is back after              | Today    | Trial: sync first |
| -------------------------------------- | -------- | ----------------- |
| 0 or 1 second                          | kept     | kept              |
| **2, 3, 5 or 10 seconds**              | **lost** | kept              |
| 5 seconds, but the browser says online | **lost** | kept              |
| 45 seconds                             | not run  | lost              |

Today, B makes its own copy 3 seconds after waking up. The network first has to be stable for a second before the app syncs, so 2 seconds are too late already.

**The trial** ([`ask-first.patch`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/ask-first.patch), about 70 lines, not in the app): at a new day, the app syncs before it makes the copies. It tries again every 2 seconds and gives up after 30.

- **It has to wait without a network, too.** The idea was not to wait if there's none at all. But right after waking up the browser says exactly that, so this rule would have changed nothing. The price: without a network, the copies come after 31 seconds instead of 3.
- **The first version broke something.** The app also removes yesterday's unfinished copies, 3 seconds after the day change. With only the copies waiting, that came too early, and 3 of the app's end-to-end tests failed because of it. In the patch, both wait.
- **With the patch,** all 37 end-to-end tests about repeating tasks and the day change pass, and the 63 unit tests of the two effects. In the simulation, the waking scenes lose nothing (0 of 320, before 13.2 and 51.8%).
- **What it doesn't solve:** a device that stays without a network for longer than 30 seconds, so the phone in the morning (68%). An app that starts and needs more than 8 seconds for its first sync. And two apps at midnight still clash (tried with the first version), harmlessly.
- **Not tried:** WebDAV and Dropbox, where a sync takes longer, the desktop and phone apps, and an account that asks a question at the first sync.

## The report of 27 December ([#12973](https://github.com/super-productivity/super-productivity/issues/12973))

**Best fit: [#12947](https://github.com/super-productivity/super-productivity/issues/12947), a fault that is repaired on `master` since 27 December, but isn't in v20.4.0.** It's not proven, because the report names no provider. Over a file (WebDAV, Dropbox), an upload arrives but its answer gets lost, the app writes the same changes a second time, and another device stumbles over them. After a restart it syncs again, but what it missed stays different.

| Played over WebDAV, 30 travel days with lost answers, a restart and a rename at the end | v20.4.0's fault still in | With the repair |
| --------------------------------------------------------------------------------------- | ------------------------ | --------------- |
| Devices stay different                                                                  | 15                       | 4               |
| Notes _and_ dates differ, as in the report                                              | 4                        | 0               |
| … and all renames still arrive, as in the report                                        | 2                        | 0               |

- **What doesn't fit exactly:** in those two, one of the notes is empty. Two different texts came up on 3 of 30 days. The days have three devices, the report has two. A scene with only a checklist, two old tasks and two devices ended equal in all 120 runs, on each provider.
- **Copies that both devices made fit less.** A daily task with a list of ten lines, some ticked on the phone and all on the computer, each on its own copy ([results](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/clash-lists.csv)):

  | Per provider (SuperSync, Dropbox, WebDAV with one file and with several: all the same) | Lists differ | Dates of other tasks differ | Both | New name missing |
  | -------------------------------------------------------------------------------------- | ------------ | --------------------------- | ---- | ---------------- |
  | One day, the other tasks moved to tomorrow on either device                            | 0 of 160     | 56                          | 0    | 0                |
  | Two days, the phone plans yesterday's other tasks for today, as in the report          | 0 of 120     | 0                           | 0    | 0                |

  If both have ticked lines, one list wins and lands on both. By the fault described below, a list only stays different if the other device never touched its own, and then that one has nothing ticked. The report has 5 and 10.

- **A fault found on the way.** The device without a network makes its copy first and finishes it or writes a note on it. The other one makes its own later and uses it, too. What happens then depends on who syncs first:
  - _The other device, as usual:_ "finished" or the note stays on the first device only, for good. The other one and a new device never get it.
  - _The device that was offline:_ the note is gone everywhere, or the task is open again everywhere.
  - It's the same over SuperSync, Dropbox and WebDAV, with one file and with several. This was replayed in the session that sorted the faults ([table](https://github.com/super-productivity/super-productivity/blob/2852a4f813/docs/plans/2026-12-28-sync-faults-issues.md), draft 7), and corrects what stood here before.

## Two more questions for the server

Both only read, print totals, hide fewer than 10 accounts and stop after 60 seconds. `copies.test.mjs` checks them on made-up rows, and `copies.sql` took 0.2 seconds on 906,000.

- **[`copies.sql`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/copies.sql):** what had the other device done to a copy before the clash? The reading, set before anybody has seen a number:
  - _Only made it:_ harmless. In the simulation, 2 of 4,502 ended wrong. "Within the same minute" means midnight, "earlier" means that a device came later.
  - _Planned it:_ the plan is mostly lost (116 of 116 in the scenes, 29 of 39 on the played days).
  - _Tracked or changed it:_ an upper limit. It's lost only if the other copy was changed as well.
  - Work that the settling device gave up itself isn't in there. It only leaves missing numbers.
- **[`assistant-apps.sql`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/assistant-apps.sql):** of the accounts that used an assistant in 30 days, how many have an app open now, within the hour and within the day? The share without one is the share whose changes have to wait.

## Not tested

- Desktop and phone apps, real sleep and waking up, and a hidden tab that the browser really slows down. In the running app, sleep was a cut connection and a clock that jumps.
- The automatic plan for deadlines and other things that the app does by itself at a new day.
- WebDAV, Dropbox and more than two devices.

## How to repeat it

`clash-play.ts` plays the scenes (`scene-wake-plan:1-40`) and days (`real-night-light:50000-50110`). `scene-listcopy-done` and `scene-listdays-none` are the ones with a list. A name that ends with `+old` takes my first copies, and with `+own` each copy gets its own creation time. The simpler log needs a checkout of `cc6791ab8b` with the `clash-*.ts` files on top. All 2,660 results are in [`clash-round6.csv`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/clash-round6.csv), and `python3 clash-mix.py clash-round6.csv` prints both tables. For the two checks in the running app, start `tools/field-sync/server.sh` and copy the file to `e2e/tests/sync/` as a `.spec.ts`.

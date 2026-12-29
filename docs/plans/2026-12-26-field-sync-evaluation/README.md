# Field sync: evaluation before the trial

> **Status, 26 December 2026:** written before the trial was built, kept as evidence. "You" is the maintainer. What has changed since:
>
> - **The trial of step 3 exists:** [plan](../2026-12-26-field-sync-trial.md), [results](https://github.com/super-productivity/super-productivity/blob/claude/field-sync-trial/docs/plans/2026-12-26-field-sync-trial-results.md), [review](../2026-12-26-field-sync-trial-review.md). It covers SuperSync only.
> - **What decides now:** [three questions, one comparison](../2026-12-26-sync-three-questions/README.md). The [five tests](../2026-12-26-field-sync-tests.md) agreed on 26 December come after it, if field sync wins there.
> - **Hosted MCP, a correction:** below it says that the new design needs no saved state on the server. That holds while an account's rows are in memory. They lie scattered on the disk, so on a slow disk the first request after a pause would be slow too, and field sync would then also want a saved copy (estimate). With 32 GB instead of 4, the whole database would fit into memory, so this matters less for both.
> - **The fixes of step 2:** the one for habit counts is accepted ([#12927](https://github.com/super-productivity/super-productivity/pull/12927)), the one for repeating tasks is dropped (#12928, closed), the one for archived tasks is a draft ([#12944](https://github.com/super-productivity/super-productivity/pull/12944)). With habits and archive, 20 of the 48 damaged days are left, now measured.
> - **The four safeguards** listed under "Review of the five stages" are in the trial. The one for a changed password still has a fault (finding 6 of the review).
> - **The server readings of step 1** are ready to run: `versions.sql` and `regular-days.sql` in `src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/`.
>
> Beside this file: [`cost.csv`](cost.csv), every sync file and what would happen to it, and [`upkeep-fixes.csv`](upkeep-fixes.csv), the verdict on each of the 898 fixes, without the reasons.

26 December 2026, measured on master `6104ba7`. This replaces the section "Umsetzung in fünf Stufen" of the handover. The idea stays: a stamp per field, and the newer change wins. But it needs [more rules](#the-rules-the-design-needs) than the handover expects.

An independent review has since attacked this plan, and its corrections are worked in. The most important one: I no longer advise waiting a quarter before you decide.

## In short

- **Don't switch any account yet, and don't build the whole engine yet.** For today's sync, land the fix for habit counts if you agree with it. The one for repeating tasks [isn't ready](#step-2-fix-todays-main-causes-then-run-the-same-days-again).
- **What comes next depends on one question: do you stand by the hard cut?** The handover says it's fine to ship a new version, allow a short transition and then turn the old sync off. In November, a month after v19.2.0 came out, 9 to 18% of active devices still ran something older, and about a third of accounts had such a device.
  - **If yes,** build only what a [trial on separate accounts](#step-3-a-trial-that-really-syncs) needs, for SuperSync alone. It cuts nobody off.
  - **If no,** put the design away and keep the tests.
- **Why waiting wouldn't help:** I had said to build it if users notice more than two faults a month that it would prevent. Since July it has been three to four. My other measure, losses on ordinary days, can't be counted on the server.
- **What speaks for the new engine:**
  - **Less upkeep.** This is the best reason. It would have made 36% of last year's 898 sync fixes unnecessary, and 55% of those since July in the product itself. Of the ones users had noticed, it's 24% and 37%. Your limit of two self-found fixes a month helps too, but it leaves the faults in ([details](#would-it-save-upkeep)).
  - **Fewer errors.** With the habit fix, today's sync still damages 1 in 43 working days and 1 in 180 light ones, and 48% of the weeks in which the phone is offline for days. If all three main faults were fixed, it would be 1 in 86, none and 16%, by calculation. The new design damaged none of these.
  - **Today's sync is hard to repair in small steps.** For one single fault, a repeating task planned for another day, four designs for a fix have been tried. Three failed their review, and the fourth still goes wrong with three devices. In the new design one rule covers this case.
  - **It works in the simulation.** With the 16 rules below it handles all 19 data types and lost nothing: not on 905 ordinary days, not in 116 whole weeks, not in 2,161 pairs of changes made at the same time. As the handover describes it, it damages about as many ordinary days as today's sync.
  - **Old versions can be locked out without losing data.** I tried it with four released versions, over WebDAV and SuperSync. The switch has to follow [four rules](#step-6-dropbox-webdav-onedrive-and-folders-by-the-same-end-date).
- **What speaks against it:**
  - **It's a big rebuild.** It would replace 33,000 of today's 110,000 lines, and another 28,500 would go. The handover hoped to need only a third of today's code. Of 306,000 lines of tests, a quarter can stay as they are. I can't say how long it takes.
  - **It brings faults of its own.** Today's engine needed 283 fixes in the three months around its launch.
  - **There's no way back later.** Once the first accounts have switched, stopping means two engines for good.
- **MCP and collaboration don't decide it.** Both would get simpler, but neither needs the switch. Today's sync can carry a hosted MCP server too, about as fast and without running the app for each person ([numbers](#would-it-help-an-mcp-server-that-works-without-the-app)).

## What the tests showed

### Ordinary days and weeks on SuperSync

One simulated person uses several devices: adds, finishes, plans and tracks tasks, counts habits, archives in the evening, and sometimes has no network. The app's real reducers and sync code replay that. The result is compared with the same days on a single device without sync. "Damaged" means that a task, date, count, note or tracked time is wrong on at least one device at the end. Different order doesn't count, as in your rule 15 on sync fixes.

|                                                         | Both devices touch the same thing without knowing | Damaged today  | With the habit fix | With both fixes, at best | Damaged with the new design |
| ------------------------------------------------------- | ------------------------------------------------- | -------------- | ------------------ | ------------------------ | --------------------------- |
| Light day: 15 actions, no tracking                      | 8%                                                | 0.8% (0.4–1.5) | 0.5% (0.2–1.2)     | 0.1% (0.0–0.6)           | 0% (0–0.1)                  |
| Working day: 41 actions, 2 h tracked                    | 19%                                               | 4.0% (2.5–5.9) | 2.3% (1.3–4.0)     | 1.9% (1.0–3.4)           | 0% (0–0.3)                  |
| Heavy day: 68 actions, 4.5 h tracked                    | 29%                                               | 2.3% (0.9–5.3) | 1.1% (0.3–3.8)     | 1.1% (0.3–3.8)           | 0% (0–0.7)                  |
| Travel day: 3 devices, bad network                      | 95%                                               | 41% (29–55)    | 31% (20–45)        | 27% (16–40)              | 0.6% (0.1–3.4)              |
| Whole week, light to working days                       | 51%                                               | 5.7% (2.9–10)  | 5.0% (2.5–9.6)     | 4.3% (2.0–8.7)           | 0% (0–2.6)                  |
| Whole week, the phone without a network for 2 to 4 days | 100%                                              | 61% (47–74)    | 48% (34–62)        | 36% (24–51)              | 0% (0–8.0)                  |

Brackets are 95% ranges. The column for the habit fix is calculated from the causes, the others are measured. "At best", because the fix for repeating tasks that I measured has since been rejected in review. Today's sync ran on 329 of these days, the new design on all 905. Its rules were built on 525 of them. Of the other 380 it damaged one travel day. A rule has since fixed most of that; what's left is a reminder that a single device would have dropped. No rule comes from the weeks. A light day makes 24 changes; your server sees 12 to 23 per active account and day.

### Harder tests

These look for missing rules and are much harsher than real life. Most rules came from them, so the fairest row is the third: I drew those cases only after every rule was in place.

| Test                                                                                                      | Today's sync                                                                                    | New design                                                                                                              |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Every pair of actions** that can touch the same thing, one on each device, neither knowing of the other | 596 of 2,161 wrong (28%)                                                                        | None of 2,161 wrong                                                                                                     |
| **Rows of 10 to 16 random actions** over several days, both devices on the same few things                | 65 of 120 wrong (54%)                                                                           | 1 of 360: a task ended up in its old project. Nothing was lost                                                          |
| **The same with new rows**                                                                                | 59 of 120 wrong (49%)                                                                           | 3 of 360 flagged. One is a false alarm. In the other two a task was kept or landed in the backlog, and nothing was lost |
| **A backup restored** during the day                                                                      | 11 of 20 days damaged. By design, it drops what other devices do until they hear of the restore | None of 40 days damaged. On 2 of them, habit counts from the offline phone survive the restore                          |
| **A device whose clock is a day ahead**                                                                   | 18 of 86 overlap days damaged                                                                   | 4 of 86                                                                                                                 |

In the pairs, today's sync mostly fails where it still keeps one whole version instead of merging both changes: folders (78 of 100 pairs wrong), the daily evaluation (35 of 40), boards (46 of 153), and an attachment beside another change to the same task (66 of 90). In 20 pairs sync stops with an error, for example when both devices sort their boards or sections. Your tests keep those stops on purpose. The pairs show which gaps exist, not how often people hit them.

### What breaks today

The 28 damaged days among the light, working and heavy ones, by cause:

| Cause                                                                                                                                                        | Days | Known as                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Both devices count the same habit, one count is lost                                                                                                         | 11   | [#12925](https://github.com/super-productivity/super-productivity/issues/12925), new                                                                                                                                                                                                                               |
| A device opened without a network adds the day's repeating tasks again. If one was already planned for another day, the devices keep different days for good | 6    | [#12926](https://github.com/super-productivity/super-productivity/issues/12926), new. The rest of [#11645](https://github.com/super-productivity/super-productivity/issues/11645)                                                                                                                                  |
| One device archives a task while the other changes its title, note or tracked time. The change is lost on all devices                                        | 6    | [#12930](https://github.com/super-productivity/super-productivity/issues/12930), new. By design the archive wins, and the merge per field leaves archive cases out. If a title or note was lost (4 of the days), a banner says so, but it calls the task "Untitled task". Lost tracked time shows nothing (2 days) |
| "Done", a project move or a planner entry lost against a plan                                                                                                | 3    | Close to [#12050](https://github.com/super-productivity/super-productivity/issues/12050)                                                                                                                                                                                                                           |
| Both devices plan the same task                                                                                                                              | 2    | [#12634](https://github.com/super-productivity/super-productivity/issues/12634), case 7                                                                                                                                                                                                                            |

Whole weeks look the same: with the phone offline for days, the first three causes alone explain 20 of the 27 damaged ones.

**Not in these numbers:** a subtask added to a task that another device archives is lost on every device ([#12924](https://github.com/super-productivity/super-productivity/issues/12924)). On the three days I built for it, today's sync lost the subtask every time, the new design never.

### Do the assumptions hold?

| Assumption                                                         | Result                                                                                                                                                                                                                                                           | Holds?                         |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Per field, the newer change wins, and ordinary days come out right | Only with [more rules](#the-rules-the-design-needs). Without the first one alone, 22 of 152 overlap days were damaged, about as many as today (24)                                                                                                               | With more rules                |
| Every field can have a rule                                        | Yes, for all 19 data types. A new field without a rule doesn't even compile                                                                                                                                                                                      | With more rules                |
| The devices' clocks are roughly right                              | With one clock ten minutes off, 1 of 172 overlap days came out wrong; a whole day ahead, 4 of 86. Each time an older change beat a newer one on the same field. Setting the clock by the server's, as the handover suggests, would prevent that                  | Yes                            |
| The server only has to number and forward                          | One table and one request on Postgres 16, with lost answers, cut connections, a crash and a restored backup: 0 of 280 accounts differed, 0 of 241,000 confirmed writes were lost. Without a version check per entry, 3 of 120 accounts differed                  | With a version check           |
| The app starts as fast as today                                    | Built from rows, 10,000 tasks take about 700 ms instead of 36, most of it for reading the rows. With a saved state beside the rows: 36                                                                                                                           | With a saved state             |
| A new device joins faster                                          | It would load rows instead of replaying the log. On a server, replaying 20,000 changes took 7 to 16 seconds and reading 10,000 tasks from rows 0.4. Not measured on a device                                                                                     | Likely                         |
| Sync gets faster or cheaper                                        | Same number of requests and nearly the same upload on SuperSync, below 150 KB a day in each direction                                                                                                                                                            | No reason to switch            |
| One file is enough for Dropbox, WebDAV and folders                 | Merges right on all 96 days. With 2,000 archived tasks, a working day moves 49 MB instead of 200 (compressed 2 instead of 14)                                                                                                                                    | Likely, no real account tested |
| You can stop after every stage                                     | Only until the first account switches. After that, stopping means two engines for good                                                                                                                                                                           | No                             |
| In the end, everyone switches                                      | Old versions can be locked out, see below. But a month after v19.2.0 came out, 18% of active devices were older or didn't report a version (9% without those), in about a third of accounts. On the desktop only the Windows installer version can update itself | Only with an end date          |

**A side finding on WebDAV,** not tied to the engine: the app reads the whole file every minute just to look for news. With 2,000 archived tasks that is about 560 MB per working day, against 200 MB for the syncing itself. A cheap check would remove it (`SPAP-29` in `file-based-sync-adapter.service.ts`). I found no complaint about it.

### Old versions meet the new format

I switched an account to a new format while the released web versions v18.14.0, v19.0.1, v19.1.0 and v20.4.0 were in use with unsent changes. The switch puts a stop sign over the old data: a file or an answer that says "newer version".

- **WebDAV:** with the sign on every old file, backups included, no version wrote anything, and all kept their unsent changes, also after a restart and an update. With the sign only on the main file, the three older ones restored the old backup over it and said "Data successfully synced".
- **An upload that is under way during the switch** can still bring old data back afterwards, again with the three older versions. Putting the sign up a second time stopped them in 7 of 7 tries, and the late change could still be read.
- **Encrypted accounts** need an encrypted sign. A plain one made two versions tell people to turn encryption off.
- **SuperSync:** if the server answers 503 with `CLIENT_UPDATE_REQUIRED`, all four stop, lose nothing and stay signed in. The older ones show the server's own text, so it has to say "please update".

### The bill

521 files, sorted one by one ([`cost.csv`](cost.csv)):

|                                                                       | Lines  | Share |
| --------------------------------------------------------------------- | ------ | ----- |
| Goes: conflicts, merging, replaying                                   | 28,500 | 26%   |
| Is written again: storing, sending, receiving, the server's sync part | 33,400 | 30%   |
| Stays: reducers, sign-in, providers, settings, checks                 | 48,600 | 44%   |

- **The new code is smaller than what it replaces.** The prototype's core has about 2,100 lines without comments. Encryption, storage, the five providers and error handling come on top. My early estimate was 12,000 to 20,000 lines in place of the 33,400. Nothing has confirmed it yet, and nobody has estimated the time.
- **Tests are the larger part.** Of 306,000 lines, about 77,000 can stay as they are: those of code that stays, and the end-to-end tests that only check what a person sees. The rest test parts that go or are written again.
- **"Stays" isn't free.** Some of those files still need changes; `task-shared.actions.ts` alone mentions operations 60 times.

## Three more questions

You asked these after the tests. A separate session looked into each one, and I checked the main claims.

### Would it save upkeep?

**Yes, and this is the best argument for it. But most of what users notice lies elsewhere.** The session judged all 898 sync fixes of the past year one by one. Two could not be judged.

| Fixes                             | Number | Not needed any more | Nothing changes | Worse |
| --------------------------------- | ------ | ------------------- | --------------- | ----- |
| All                               | 898    | 320 (36%)           | 568 (63%)       | 8     |
| Noticed by users                  | 161    | 38 (24%)            | 119 (74%)       | 2     |
| Since July, in the product itself | 333    | 182 (55%)           | 147 (44%)       | 4     |
| Since July, noticed by users      | 63     | 23 (37%)            | 39 (62%)        | 1     |

- **What would go away:** trouble with vector clocks, full imports, overwritten tasks, and sync that stops.
- **What users notice** is mostly in code that stays (90 of the 161): sign-in, requests to WebDAV, Dropbox and OneDrive, Android and iOS, old data.
- **What can come back:** 174 of the fixes sit in parts that would be written again.
- **What the count can't show:** the new engine's own faults. Today's engine needed 283 fixes in the three months around its launch.
- **Your limit helps too, but it doesn't replace the design.** On 11 November you decided to fix at most two self-found sync faults a month until the big sync services are split ([Make sync boring](https://github.com/super-productivity/super-productivity/blob/master/docs/plans/2026-11-09-make-sync-boring.md), decision 1). What users report and what was never released doesn't count towards it. So the limit would have left those, plus two a month:

| Fixes in the product, rounded | Landed | With the limit | With the new design | With both |
| ----------------------------- | ------ | -------------- | ------------------- | --------- |
| The past year                 | 730    | 340            | 420                 | 220       |
| Since July                    | 333    | 125            | 150                 | 65        |
| Since 12 November             | 98     | 27             | 51                  | 18        |

- **The limit saves fixes, not faults.** What isn't fixed stays in the app. The new design prevents the fault itself.
- **The limit hasn't held so far,** as the last row shows. Meanwhile the folder `op-log/sync` grew from 21,810 lines on 9 November to 24,687.

I judged 40 random fixes myself without seeing the verdicts. 34 matched. In the other six I had been kinder to the new design, and after reading the code I agree with the session on five of them. None of the 40 was one that users had noticed, because I knew those verdicts already. The independent review checked 27 more and doubted two ([#10481](https://github.com/super-productivity/super-productivity/issues/10481), [#11871](https://github.com/super-productivity/super-productivity/issues/11871)). Without them, users still noticed about three faults a month that the design would prevent.

### Would it help an MCP server that works without the app?

**Yes, it would make a hosted one simpler. But today's sync can carry one too, about as fast, so this alone is no reason to switch.**

In that session you said what you mean: one server for many people, and it may briefly see someone's data in plain text if they opt in. So I measured one request, from the encrypted data in Postgres to the finished answer:

|                                                           | New design | Today's sync with a saved state |
| --------------------------------------------------------- | ---------- | ------------------------------- |
| Read 1,000 open tasks                                     | 40 ms      | 70 ms                           |
| The same with 5,000 archived ones                         | 210 ms     | 90 ms                           |
| Change 20 of 1,000 tasks at once with the app's own logic | 60 ms      | 70 ms                           |
| Read 10,000 open tasks                                    | 430 ms     | 580 ms                          |
| The same with 20,000 archived ones                        | 1.2 s      | 0.6 s                           |
| Memory for that last one                                  | 23 MB      | 22 MB                           |

The saved state is the person's data after the last request, stored encrypted. 100 changes came after it, about a week of average use. In the new design, leaving out the archive means the server may know which tasks are archived.

- **Nobody needs an app of their own on the server,** with either design. The app's real reducers and task services run in plain Node, without a browser and without changing the app. One process of about 180 MB can serve everyone. The services for one more person take 2 ms and 0.6 MB, plus the data. The "reducer extraction (about 240 files)" from the plan of 11 October isn't needed.
- **What the new design saves on the server:**
  - **The saved state.** Today the server has to keep one for everyone who opts in, and bring it up to date with every request. Without it, it has to replay the whole log: 1 second for 5,000 changes, about a year of average use, and 7 to 16 seconds for 20,000. Normal syncing never shortens that log. With the new design the server keeps nothing but the rows, and ticking off one task touches a single row (1 ms).
  - **The password.** Today every device encrypts with a key of its own, made from the password, so the server would need the password itself. A new format could give each account one key to hand over.
  - **Wrong merges.** If a device has unsent changes to the same task, today's faults apply to the server's changes as well. A bulk edit can even stop sync on that device until the person picks a side, so today the server should change one task at a time.
- **What stays the same:** the app's logic for bigger changes, sign-in, keeping the key safe, permissions, undo and the tools. The day's repeating tasks don't need the app with either design: I let the app's code in Node create them, also while a second device did the same offline, and each task was there exactly once. Updates from Jira or GitHub are untested.
- **It doesn't have to wait for the new engine.** The session on this suggests deciding about sync first. The decision is quick, but the engine isn't: it needs a trial and then the rest of the rebuild. On today's sync the server can be built now, and the tools, sign-in and permissions would carry over. Only the saved state would be thrown away, a few hundred lines by estimate. It would replace [decision 2 of 11 October](https://github.com/super-productivity/super-productivity/blob/master/docs/plans/2026-10-11-agent-task-capture.md), which lets a server-side MCP only add tasks.

There is no such server yet, only trials. On today's sync, the app's code in Node created, moved, planned, tracked and archived tasks against a simulated SuperSync server, and a second device received it all. On the new design I tried reading, one change and the bulk change. Not tested: key handling and many people at once.

### Would it make collaboration easier?

**A little, but it's no reason to switch.** This comes from reading the code, nothing was built.

- **Easier:** sharing a project. Its rows can hold what everyone sees, and separate rows my time, plan and reminders. Today one operation carries both. A read-only page also gets simpler, because nothing has to be replayed.
- **The same:** live updates, rights, and two people editing one note.
- **Harder:** showing who changed what, because the new server keeps no log.
- **Most of the work lies elsewhere:** a key per shared project, members, rights and invitations. Your [plan of 21 October](https://github.com/super-productivity/super-productivity/blob/master/docs/plans/2026-10-21-multi-user-collaboration.md) names five reasons against shared projects in SuperSync, and the new design removes one of them, the limit of 20 devices.
- **Demand is small.** The most popular request ([#3969](https://github.com/super-productivity/super-productivity/issues/3969)) has 8 👍. Plainspace already covers handing over tasks.
- **If the new engine comes for other reasons,** give every row an area from the start, with its own key and counter. Otherwise sharing would need a second change of format, and old versions would have to be cut off again.

## Review of the five stages

| Stage              | Problem                                                                                                                                                      | Change                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 1. Fuzz comparison | "In no mix worse than today" proves too little. Today's sync fails 69 of the 120 fixed runs but damages only about 1 in 25 working days                      | Compare on ordinary days, against today's sync with its main faults fixed                                                    |
| 2. Shadow run      | Nothing is sent, so nothing is ever merged. It tests the translation, not the sync. Writing everything twice also hides the real start time                  | A trial that really syncs, on separate accounts                                                                              |
| 3. SuperSync       | This is where it stops being reversible, but no decision comes before it. "Done when all accounts have switched" may never be true                           | Decide first, with a fixed end date                                                                                          |
| 4. File providers  | Planned as a late extra, but they decide whether anything can be deleted. In your survey, 36 people with a phone sync through files and 41 through SuperSync | Switch by the same date, with the four rules from [step 6](#step-6-dropbox-webdav-onedrive-and-folders-by-the-same-end-date) |
| 5. Delete          | No list and no date                                                                                                                                          | The list is there now. Fix the date before stage 3                                                                           |

Six more points:

- **It must replace more than "Make sync boring".** Decision 10 in `ARCHITECTURE-DECISIONS.md` declines version numbers per entry on the server, and decision 8 rejects waiting for old versions to disappear. "Make sync boring" itself says "no per-field timestamps", and it asks for no new fuzz tests until the four biggest sync services are split. One worry in decision 10 can be dropped: the new server learns less, not more. It sees an ID, a version and a size per entry; today also the kind of action, the device and its time.
- **One of your two conditions from September is met.** The [architecture review](https://github.com/super-productivity/super-productivity/blob/master/docs/plans/2026-09-26-sync-architecture-review.md) of 26 September asked for two things before a new protocol: a quarter of data showing that this kind of bug keeps coming, and an end date for old versions. The bugs kept coming: the design would have made 86 of the quarter's 160 product fixes unnecessary, 10 of them for something users had noticed. The end date is still missing.
- **On the end date, two of your statements clash.** The handover calls a hard cut fine. Your November decision (F2 in the [fleet plan](https://github.com/super-productivity/super-productivity/blob/master/docs/plans/2026-11-10-sync-fleet-boundary.md)) stops old versions only when under 5% of active devices run them. That is now [decision A](#decision-a-do-you-stand-by-the-hard-cut).
- **Four safeguards would be lost.** Each was added after a real fault, and the handover has no replacement for any of them:
  - The banner that names a task whose changed title or note lost against another device ([#8694](https://github.com/super-productivity/super-productivity/issues/8694)).
  - The safety copy the app makes before another device replaces all data ([#8107](https://github.com/super-productivity/super-productivity/issues/8107)). A restore would look like ordinary changes, so nothing would trigger it.
  - The server's refusal of changes encrypted with an old password ([#8730](https://github.com/super-productivity/super-productivity/issues/8730)). It needs a key number per account.
  - The check that keeps a new device's example tasks out of an existing account ([#7985](https://github.com/super-productivity/super-productivity/issues/7985)).
- **"Restore from History" isn't mentioned.** It replays the server's log, which the new server no longer keeps. It already refuses encrypted accounts, and encryption is mandatory on SuperSync, so it can probably go. But that should be a decision, not a surprise.
- **One leaner way has already been tried.** Deriving the changed fields from today's log was built and rejected on 3 October ([#10482](https://github.com/super-productivity/super-productivity/pull/10482)). That leaves two candidates: today's sync with its main faults fixed, or the new engine.

## The plan

Numbers marked with \* are my proposals. Steps 1 and 2 can run side by side.

### Step 1: Finish testing the assumptions

Done: the old versions, all 19 data types, whole weeks, restored backups, a wrong clock, and the bill. What's left needs you or real hardware:

1. **Old devices (you). This one matters most now.** How many are still older than v19.2.0? The query is in [#10397](https://github.com/super-productivity/super-productivity/issues/10397), and the next reading was planned for 6 December. It shows how fast people update, and so how much a hard cut would hurt.
2. **Real days (you).** Run `regular-days.sql` with `psql` on the hosted server. It only reads, takes 400 accounts and prints totals. The simulated values stand beside the real ones, so you see how realistic my days are. It can't show losses: row 8 counts how often devices change the same thing, and harmless merges are counted too.
3. **One real Dropbox and one real WebDAV account.** Files of 20, 200 and 700 KB, two devices writing at once.
4. **A real Android phone.** Start with 300, 1,000 and 10,000 tasks.

The last two only matter if decision A turns out "yes", so they can wait until then.

### Step 2: Fix today's main causes, then run the same days again

1. **Habit counts** ([#12925](https://github.com/super-productivity/super-productivity/issues/12925)). The fix, [#12927](https://github.com/super-productivity/super-productivity/pull/12927), is a draft and **needs your decision,** because it reopens yours of 3 October (D11) to wait for a user report. What's new is that it is the most frequent loss on ordinary days. The review found a serious mistake in its first version, which is corrected. The full sync tests only run once it leaves draft.
2. **Repeating tasks** ([#12926](https://github.com/super-productivity/super-productivity/issues/12926)). **No fix is ready.** [#12928](https://github.com/super-productivity/super-productivity/pull/12928) is at its fourth design. Three failed their review, and the current one still goes wrong in rare cases with three devices: an older plan can win, or a newly joined device misses tracked time. The cause is that a task's day is written in two ways, by the task and by the planner, and today's sync never compares the two. I'd close it and leave the issue open: nobody has reported the fault, and each small fix has caused a new one.
3. **Archived tasks** ([#12930](https://github.com/super-productivity/super-productivity/issues/12930)). In the running app, the other device's change was lost 12 times out of 12. No fix has been started, because it **needs your decision** too: the docs say that archiving always wins. It still could, with the lost change sent again as a change to the archived task. [#12924](https://github.com/super-productivity/super-productivity/issues/12924) belongs next to it: the same situation with a new, moved or converted subtask. It has a different cause and needs its own fix.
4. **Two self-found sync fixes a month at most,** as you decided on 11 November. The fixes above count towards it.

**What the fixes achieve on the same days:**

|                                                                                             | Damaged days repaired, of 48 | Damaged weeks with the phone offline repaired, of 27 |
| ------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------- |
| Habit fix alone, by calculation                                                             | 16                           | 6                                                    |
| With the fix for repeating tasks, at best (measured with versions that were later rejected) | 24                           | 11                                                   |
| With all three, by calculation                                                              | 36                           | 20                                                   |

Nothing was newly damaged. But these days didn't show any of the mistakes that the reviews found, so they don't catch everything. That goes for the new design too.

- **Done when** the same days have run again. Keep them as a regression test, whatever you decide next.

### Decision A: Do you stand by the hard cut?

I had set three conditions for a new engine. Two are settled, and only you can settle the third.

| Condition                                                                                                                                                    | Where it stands                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Need:** people with two devices lose something on more than 1 day in 200*, or users notice more than two faults a month* that the new engine would prevent | **Met.** Since July it was three to four faults a month. The first half stays open: with the habit fix, the simulation says about 1 day in 140, but anything from 1 in 70 to 1 in 280 fits                                                                                                                                           |
| **Payoff:** at least a quarter\* of the sync code goes, and file providers switch too                                                                        | **Just met:** 26% goes by the count, if they do switch. _On 29 December, the maintainer decided that they can follow later ([what that costs](../2026-12-26-sync-three-questions/README.md#field-sync-in-practice)). Counted on that day with today's sync deleted: 53 to 56% goes, if files switch too, and about 7% if they don't_ |
| **End date:** you are willing to stop old versions within months                                                                                             | **Open**                                                                                                                                                                                                                                                                                                                             |

- **If yes, go on with step 3.** This replaces your decision of 11 November against stamps per field. Splitting the four biggest sync services can pause during the trial: the new engine would replace all four, 9,800 lines together.
- **If no, stop here.** Without an end date you'd look after two engines for good. Go on with single fixes, keep the tests, and leave the design on file.
- **Waiting won't answer it.** I had suggested a quarter of keeping to your limit first. But the limit leaves out what users report, so it wouldn't change the first condition.

If you want a hosted MCP server, that speaks for the new engine, but it isn't a need of its own: [it also works on today's sync](#would-it-help-an-mcp-server-that-works-without-the-app).

### Step 3: A trial that really syncs

- **Build first,** for SuperSync only: storing, sending, receiving, encryption, the server's part, and marks for what the app changes by itself (rule 1). File providers, moving old accounts and locking out old versions come later. It's still a good part of the engine, and I can't say how long it takes.
- **Setup:** a separate build with its own app ID on your desktop, phone and browser, with new accounts on a test server. Only the new engine runs. It starts from a backup of your data, and your old account stays untouched as the way back. Nobody else is affected.
- **Check:** each device keeps a local diary of its actions. Merged by time and replayed on one device without sync, the diaries show what should have come out. That is the yardstick of the simulation, applied to real days.
- **What stays of the shadow run:** one test that turns a real backup into rows and back without a difference.
- **Done when** 30 days\* with at least two devices, some of them offline, show no unexplained difference, and the phone starts no slower than today.
- **Stop if** an everyday case loses data and no simple rule helps. Then what you've lost is the work, not anybody's data.

### Decision B: The point of no return

This comes before the first real account switches. Write down:

1. the end date for old versions and self-hosted servers, and what people see from then on
2. how long both engines may run side by side: at most six months\*
3. who deletes the old engine, from [`cost.csv`](cost.csv), by when
4. until when an account can go back
5. what replaces decisions 8 and 10, "Make sync boring" and "Restore from History"
6. what happens to the third-party iOS app that speaks today's protocol ([#12203](https://github.com/super-productivity/super-productivity/issues/12203))

### Step 4: Preparation nobody notices

- **The app already understands a refusal, but no server sends one yet.** Answer every request of an old version with 503, `CLIENT_UPDATE_REQUIRED` and a text that says "please update". Never answer with 401 or 403, which signs people out after three tries, and never reject single changes, which are then lost for good.
- **Still missing:** Android reminders (`SuperSyncBackgroundProvider.kt`, `RepeatCfgSync.kt`), plugin lists, and an update for self-hosted servers.
- **Done when** all of this has been released on every platform, together with the new engine, switched off.

### Step 5: SuperSync, safest accounts first

1. **New accounts that opt in.** No old data, no old devices, nothing to convert.
2. **All new accounts.** From here on, the old group stops growing.
3. **Volunteers with existing accounts.** The old log stays readable for 30 days\* as the way back.
4. **Everyone else in portions,** 1%, 10%, 50%, all\*. An account moves once all its devices seen in the last 45 days have a version with the new engine; the rest move on the end date.

**Pause if** accounts go back, the server refuses writes or reports come in. There is no telemetry, so these are the only signals.

### Step 6: Dropbox, WebDAV, OneDrive and folders, by the same end date

_Since 29 December, they follow later, and today's files stay as they are ([the easiest move](../2026-12-26-sync-three-questions/README.md#field-sync-in-practice)). Most of these rules may not be needed then._

The format is one compressed file under a new name, with the archive in a second one. The switch follows four rules, each from a test in which leaving it out went wrong:

1. **Put the stop sign on every old file, backups first.** Otherwise older versions restore the backup over it.
2. **Encrypt the sign if the account is encrypted.** Otherwise people are told to turn encryption off.
3. **Keep looking at the old files until the end date.** If an old version finishes an upload late, take over its change and put the sign up again.
4. **Folders and WebDAV servers without reliable versions need a lock.** This one is from reading the code, not from a test.

### Step 7: Delete the old engine

By the list and date from decision B. Only the converter stays for another year.

## The rules the design needs

Rules 1 to 14 each have a test that goes wrong without them. The exception is rule 8, where I only chose which of two changes counts. The last two come from measurements. The handover counts ten extra rules in a README I don't have, so some may be the same.

**Who wins**

1. **What the app writes by itself never beats a person.** New entries, such as the day's repeating tasks, get the lowest stamp of all, and so do settings nobody has touched. A change to an existing entry gets a stamp directly after the value it replaces. The same goes for side effects of a command. **The app has to mark such changes, and mostly doesn't yet.** My test told the new engine which ones they were. The app itself marks only the plan for a new day (`automatic-day-plan-actions.ts`), not the day's repeating tasks, nor the plan for today that starting the timer adds.
2. **What can be calculated isn't synced:** lists, total time, a parent's estimate. Synced like a normal field, an old sum survived.

**Deleting and archiving**

3. **An archived task reads as done and without a plan,** whatever another device changed meanwhile. Its subtasks keep their own state, as you decided in [#11754](https://github.com/super-productivity/super-productivity/pull/11754).
4. **A delete or archive mark sits on the task or project itself and names what went with it,** one cell per name, so that the marks of two devices add up. What was moved out or changed later stays.
5. **Links to something deleted are ignored, not cleared.** If the tag comes back, its links do too.
6. **Folding a section or sorting cards never brings something deleted back.**

**Places**

7. **A place names what it is in:** the section, folder or board. The backlog mark names its project.
8. **Moving a task to a project and putting it under another task are one choice.** The later one counts.
9. **If two folders are put into each other, the newer move counts.**

**Plans, numbers and settings**

10. **A plan is three fields: day, time and reminder.** A time only counts on its day, a reminder only for its time.
11. **Counting adds to the device's own share. A typed-in number sets a new base** for what was shown at that moment.
12. **Time tracked on a task stays there** when the task gets subtasks, and is only shown on the first one.
13. **Settings are stored one by one,** not as a block.

**Storing and sending**

14. **The server keeps one row per entry with a version number** and refuses a write based on an older one. It also grows less: 17 rows for a working day instead of 132.
15. **A saved state sits beside the rows,** for a fast start.
16. **Whole rows are sent, not only the changed fields.** They cost 61 KB upload per working day, about as much as today, and 49 KB if tracked time gets its own row. With encryption, partial rows would make the server handle pieces again.

**Three small oddities are left.** If both devices give a task its first subtask, each subtask inherits the estimate. A subtask turned into a main task stays in the old project if the other device moves its parent at the same time. And a task put under a parent that the other device deletes returns to its old project.

## Limits of these numbers

- **The days are invented.** I chose how often phones are offline (1 in 20 openings) and how often people count habits, and everyone has three repeating tasks. People who use neither lose less. Step 1.2 checks this.
- **The days only show how changes merge on SuperSync.** No request fails, nobody kills the app or changes settings, and no old version takes part. Since October users noticed eleven faults that the new design would prevent, and only two of them could have shown up in these days ([#11184](https://github.com/super-productivity/super-productivity/issues/11184), [#11645](https://github.com/super-productivity/super-productivity/issues/11645)). So real life has faults that these days can't show, with either engine.
- **What counts as damage is my choice,** the same for both engines. Not counted: a different order, where a task ends up when one device archives it while the other changes or deletes it, and a missing plan for today that only the app itself would have made.
- **The check for pairs and random rows is my own as well.** It flagged both engines wrongly at first, and I corrected it case by case. The rules were found with the same pairs and rows, so "none of 2,161" flatters the new design. The 360 new rows are the fairer test. To see whether it notices a missing rule, I switched them off one at a time. The first time, it missed 9 of the 14 things I had switched off. It was too lenient in places and skipped the settings, the daily evaluation and work sessions altogether. I repaired that and ran everything again. Now it notices every one of the first 14 rules except number 8. Of the 596 pairs that today's sync gets wrong, I went through 40 by hand: 36 are clear mistakes, 4 a matter of opinion, such as a deleted project that stays deleted although the other device renamed it later.
- **Habits with a stopwatch are missing,** only clicked ones are in. Time tracked on tasks is covered, also while news from another device arrives.
- **The new design has only run in the simulation.** No real phone, no real provider, no encryption or compression in the loop, and on the server no sign-in, quotas or WebSocket.
- **The three main faults of today's sync also show in the running app** ([step 2](#step-2-fix-todays-main-causes-then-run-the-same-days-again)). The other damage was only seen in the simulation, which runs the app's real code.
- **The MCP times** come from invented accounts and a database on the same machine, one request after the other. Sign-in, network and key handling aren't included.
- **Old versions:** tested as web builds, not as desktop, Android or iOS apps, and v18.14.0 not with split files.
- **The bill sorts whole files,** by name and purpose. It doesn't say how long the work takes.

## Running it again

The prototype and all tests are on this branch. The prototype's core comes from the session "Sync architecture redesign"; I extended it. In a checkout of the branch:

```bash
npm ci && npm run env
```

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

The 360 new rows are `--mix 10001-10360`.

The top of each `run.ts` explains the other options and how to switch off a rule. `days-tools/server/test.sh` runs the Postgres test, `days-tools/hosted/test.sh` measures a request of a hosted MCP server, `days-tools/start/` the start time, and `e2e/old-versions/playwright.config.ts` explains the test with released versions.

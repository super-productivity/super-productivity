# What really clashes on people's devices?

> **Status: Report, 2026-12-27.** The estimate missed its test, so there is no estimate for real life. What's left for the server is a plain count of days with a clash ([how to read it](#the-count-on-the-server)). The first report ([`regular-days.sql`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/regular-days.sql)) stays.

## The answer

**The server's rows can't tell us well enough how many days go wrong.** For today's sync with both fixes, the estimate was allowed to be a third off on days it hadn't seen. One way round it was, the other way it was half too high:

| Fresh days, today's sync with both fixes             | Days | Estimate | True   | Off      |
| ---------------------------------------------------- | ---- | -------- | ------ | -------- |
| Learned without the travel days, predicts them       | 180  | 31.5     | **34** | −7%      |
| Learned from the travel days only, predicts the rest | 360  | 29.9     | **20** | **+49%** |

Nobody knows the mix of real days, so it has to work both ways. The true numbers of the other two versions were within their ranges, but that proves little: they had only 0 to 3 wrong days each, and the ranges are wide.

**The error comes from the weeks** (seven days in one go, the phone offline for a few of them): 25 estimated, 14 true. On single days it was 4.7 against 6. Chance may be part of it, as 20 wrong days are few. I haven't changed the method after seeing this, because then the test would no longer be one.

## What holds anyway, in the simulation

1. **A missing number is a change that a device gave up.** On 870 days, 6,061 numbers were missing on the server, and 5,867 of them (97%) were given up. Of the 5,876 changes given up, all but 9 left a gap.
2. **Without a visible clash, nothing went wrong with today's sync.** 421 of 770 days had neither a missing number nor a settled task, and none of them ended wrong. That holds for the released version, too. The simpler sync got 1 of these days wrong.
3. **The other two versions get far fewer days wrong.** The same 770 days:

   | Version                    | Wrong days |
   | -------------------------- | ---------- |
   | Today's sync, released     | 123        |
   | Today's sync, both fixes   | 68         |
   | The simpler sync           | 5          |
   | The new sync, older engine | 3          |

   This is no rate for real life. Travel days and weeks are 300 of the 770 days.

4. **Dates cause most of it.** On 44 of the 68 wrong days, a task has the wrong date or reminder. On 24 of the 44, it's the day's copy of a repeating task, see below. The rest is mostly "done", the project, tags, or a task that is archived on one device only. Whether that is so in real life, too, is exactly what stays unknown.
5. **The app's version hardly matters for what the server sees.** With the code for settling clashes from v20.4.0, the three numbers below differ on 3 of 92 days from the version that I learned from.

**For the version that people have today, the same method was within a third both ways** (−7% and +8%). I had set the test for the version with both fixes, so this doesn't count as passed. It would need a test of its own on new days.

### The copy of a repeating task

It is [#12926](https://github.com/super-productivity/super-productivity/issues/12926): one device plans the day's copy for later, and another one that hasn't seen this makes the same copy again and wins. Four designs of a fix didn't hold up ([#12928](https://github.com/super-productivity/super-productivity/pull/12928), closed). I compared the rows of all 24 days with the issue:

- **22 days fit:** the plan reached the server first, then the other device's copy replaced it. On some of them all devices end on the same wrong date, while the issue describes devices that stay different.
- **`travel 30036` is the other way round:** the other copy got there first, and the plan lost anyway. The issue says that this order ends right.
- **`travel 30011` has another cause:** one device finished the copy, the other gave it a time. The task ends up open, with that time.

## The count on the server

`clashes.sql` counts the shared days with any sign of a clash. The reading was set on 27 December, before anybody had seen a number:

> Under 1 in 100 counted shared days with any sign: today's sync is good enough, because no simulated day without a sign went wrong (421 of 421). More: no verdict, it only shows how often and at what devices clash.

**A limit of this reading:** 421 days without a wrong one still allow for up to about 7 in 1,000 wrong (95% sure). So together with just under 1 in 100 days with a sign, more than 1 in 100 could be wrong. And real days can have damage that the simulated ones don't.

## How it was measured

The chance that a day goes wrong grows with three numbers that the server can see: ordinary tasks that a device sent again after a clash, the same for copies of repeating tasks, and missing numbers. I chose these on 210 days that earlier sessions had played and wrote that down before looking at the fresh days (commit `4a5b530`). Changed after that, and also before looking: the rows come from the released version, as the lead session asked.

- **Rows:** app code of `claude/vibrant-ramanujan-g7hpaz` at `1067dbc`, without the habit and the archive fix.
- **Verdicts:** this branch, which has the habit fix, with the archive fix (#12944 at `0162d8ec00`) on top.
- **Days:** 230 with the seeds 7900 to 7999, and 540 fresh ones from 30000 on.
- **Same verdicts as before?** Today's sync came out differently on 2 of the known days that I played again: `work 47` and `travel 7924`. In 7924, a wrong day became right. I didn't look into why.

## What a real server can't show

- **Gaps without a clash.** An import, "use the other device's data" and a change that the server refuses as invalid also leave gaps. None of them is in the simulated days. Only the import can be told apart, and those days are left out.
- **Whether the kinds are the same.** Settings, boards and folders clash in real life, too, and no simulated day has that. A clash over a project was settled on 2 of the 770 days. The count lists such kinds by name.
- **Whether anybody noticed.**

## Not tested

- The whole app v20.4.0. Only its code for settling clashes was tried, in a build that is otherwise newer.
- The numbers of real accounts. Nothing ran on the production server.
- No fresh reader has attacked the estimate. It failed without one.

## The files and how to repeat it

In [`days-tools/server-report/`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/):

- `clash-days.csv`: the 770 days with their three numbers and the four verdicts. This repeats the test in seconds: `node clash-learn.mjs clash-days.csv 30000 39999`
- `clash-wrong.csv`: what was wrong on each wrong day, as released and with both fixes. At most 12 differences a day, each cut after 90 characters.
- `clash-play.ts` plays days, `clash-csv.mjs` turns them into the CSV, `archive-fix-12944.patch` is the fix for the verdicts.
- `clashes.sql` counts on the server. It took 1 second on 906,000 made-up rows and reads one account at a time through the index. On 680 played days, it finds the same signs as the CSV, except for one day that it leaves out because of a repair. `clashes.test.mjs` checks it.

## Round 6: why do real devices clash more often?

> **Status: Running since 2026-12-28.** Written before anything was played.

**What the code says.** When the day changes, an app that is running makes the day's copies of repeating tasks within about a second, without asking the server first. The same happens after waking up if no sync starts within 2 seconds, and at a start if the first sync takes over 8. So two devices can make the same copies without knowing of each other.

**What gets played:** the eleven situations in [`clash-scenes.ts`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/clash-scenes.ts). Two of them are for people without repeating tasks, because every app also repairs the order of Today by itself at the day change. Each one 160 times with changed times, 40 times for each thing that a person does with such a copy: finish it, track time on it, write a note, plan it for later. The rate of a situation is weighted 20 : 15 : 11 : 7, as in the test days. "Loses something" means that a thing that the person did ends up nowhere, or that the devices stay different.

**Days like the real ones, set before they were played:** ordinary days (light, work, heavy) from seed 50000 on, as they are, and with one cause added, see [`clash-real-days.ts`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/clash-real-days.ts). 74% of them are light, 20% work and 6% heavy, so that time is tracked on 26 of 100, as on real days. How many days of each kind go into the mix is worked out from the server's signs only, never from what goes wrong. The server can't tell the midnight case from the waking case, so there are two answers: one with midnight only, one with waking only.

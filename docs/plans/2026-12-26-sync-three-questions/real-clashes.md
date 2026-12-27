# What really clashes on people's devices?

> **Status: Report, 2026-12-27.** The estimate missed its test, so there is no new number and nothing to run on the server. The first report ([`regular-days.sql`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/regular-days.sql)) stays.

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

4. **Dates cause most of it.** On 44 of the 68 wrong days, a task has the wrong date or reminder. On 24 of the 44, it's the day's copy of a repeating task: one device planned it for later, the other was offline and made the same copy again. The rest is mostly "done", the project, tags, or a task that is archived on one device only. Whether that is so in real life, too, is exactly what stays unknown.
5. **The app's version hardly matters for what the server sees.** With the code for settling clashes from v20.4.0, the three numbers below differ on 3 of 92 days from the version that I learned from.

**For the version that people have today, the same method was within a third both ways** (−7% and +8%). I had set the test for the version with both fixes, so this doesn't count as passed. It would need a test of its own on new days.

## How it was measured

The chance that a day goes wrong grows with three numbers that the server can see: ordinary tasks that a device sent again after a clash, the same for copies of repeating tasks, and missing numbers. I chose these on 210 days that earlier sessions had played and wrote that down before looking at the fresh days (commit `4a5b530`). Changed after that, and also before looking: the rows come from the released version, as the lead session asked.

- **Rows:** app code of `claude/vibrant-ramanujan-g7hpaz` at `1067dbc`, without the habit and the archive fix.
- **Verdicts:** this branch, which has the habit fix, with the archive fix (#12944 at `0162d8ec00`) on top.
- **Days:** 230 with the seeds 7900 to 7999, and 540 fresh ones from 30000 on.
- **Same verdicts as before?** Today's sync came out differently on 2 of the known days that I played again: `work 47` and `travel 7924`. In 7924, a wrong day became right. I didn't look into why.

## What a real server can't show

- **Gaps without a clash.** An import, "use the other device's data" and a change that the server refuses as invalid also leave gaps. None of them is in the simulated days. Only the import can be told apart.
- **Whether the kinds are the same.** Settings, boards, projects and folders clash in real life, too, and no simulated day has that.
- **Whether anybody noticed.**

## Not tested

- The whole app v20.4.0. Only its code for settling clashes was tried, in a build that is otherwise newer.
- The numbers of real accounts. Nothing ran on the production server.
- No fresh reader has attacked the estimate. It failed without one.

## What could come next, for the maintainer to decide

- **Leave it.** The line for the first report stays as it is.
- **Only count.** `clashes.sql` can still say on how many shared days there is any sign of a clash. In the simulation, no other day went wrong with today's sync. So if that is under 1 in 100, it would speak for today's sync. If it's more, it says nothing. Real days can have damage that the simulated ones don't.
- **A new test for the released version,** on days that nobody has played yet.

## The files and how to repeat it

In [`days-tools/server-report/`](../../../src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/):

- `clash-days.csv`: the 770 days with their three numbers and the four verdicts. This repeats the test in seconds: `node clash-learn.mjs clash-days.csv 30000 39999`
- `clash-play.ts` plays days, `clash-csv.mjs` turns them into the CSV, `archive-fix-12944.patch` is the fix for the verdicts.
- `clashes.sql` counts on the server. It took 1 second on 959,000 made-up rows and reads one account at a time through the index. `clashes.test.mjs` checks it. I had built it before the test was through.
- `clash-answer.mjs` would turn its output into the estimate. It says itself that the estimate missed its test.

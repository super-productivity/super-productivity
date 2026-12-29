# The referee's days

Plays the same days on every way that is compared in
[the plan](../../docs/plans/2026-12-26-sync-three-questions/README.md). Results:
[`referee.md`](../../docs/plans/2026-12-26-sync-three-questions/referee.md).

```bash
git worktree add ../way <branch of the way>          # it needs src/app/field-sync/bench
tools/referee/build.sh ../way today                  # or field, simple; a few minutes
../way/tools/field-sync/server.sh start
node tools/referee/play.mjs out.jsonl --app=../way/.tmp/bench/todaySyncBench/browser \
  --way=A --ideals=.tmp/ideals --parallel=3
node tools/referee/report.mjs out.jsonl
```

- `days.mjs`: the days, each with what is right, written before it was played.
  `days-held.mjs` and `days-held2.mjs` are 14 more. They were kept back until 2026-12-29,
  and the two `.sha256` files show that they haven't changed since they were written.
- `verbs.js`: what a person or an assistant does, through the app's own services.
- `lib/player.mjs`: devices, networks, restarts. `lib/view.mjs`: what a device shows.
- `attacks.mjs` and `random-days.mjs`: the second review, to lose data with. Play them with
  `--file=$PWD/tools/referee/attacks.mjs`.
- `--only=alone` plays the days on one device: does what was written down hold there?
- `--fault=skip` leaves one step out of each day. The check has to notice.
- `old-days.patch`: for the 67 older days (`tools/field-sync/bench-days.mjs` on
  `claude/field-sync-trial`). It adds the missing `--fault=closed`, counts how often a fault
  hits, counts habits the way the app does since #12927 (leave that part out for a way
  without it), and answers the browser's "are you sure?", which it had always refused.
- `attacks-a.mjs` and `attacks-b.mjs`: scenes from reading the code of way A and way B. `account.mjs <app>`: passwords, a backup,
  another account, an app closed while it catches up. `live-timer.mjs <app> 60 6`: a timer in
  real time beside changes that come in. `closed-timer.mjs`: the app ended during a sync.
- `--mixed=B:<folder>`: device B has another version of the app in the same account.
  `release-bench.py <checkout of a release> <checkout of A>` adds the hook to a released
  version, which is then built with `ng build --configuration productionWeb`.
- `day-table.mjs`: one line per day with the verdict for each way.
- `attacks-b2.mjs`: the second attack on way B, with w06 to w17 in `account.mjs`.
  `variants-b.mjs`: its repairs in other forms, with v1 to v4 in `account.mjs`.
- `--update=<folder>` beside `--mixed`: at the end the older version is updated, and everything is
  compared again.
- `attacks-c3.mjs`: the attack on the repaired field sync, with y03 to y18 in `account.mjs`.
  y06 needs `OLDER=<folder>`, a build of the version before. `deleted-timer.mjs`: a task is
  deleted while its timer really runs elsewhere.

# The lead session's tools

What the lead session used to check the reports on field sync, saved on 30 December 2026. Nothing here
belongs to the app. All of it ran once from an empty folder that day, with
[`claude/field-sync-every-change`](https://github.com/super-productivity/super-productivity/tree/claude/field-sync-every-change)
at `37ab39e4a8`.

## Setting up

```bash
git fetch origin claude/field-sync-every-change
git worktree add --detach ../field FETCH_HEAD
cd ../field && export FIELD=$PWD
npm ci                                     # half a minute
npm run field-sync:bench-build             # the app with either sync, two minutes
export PORT=1988 FIELD_SYNC_DIR=$HOME/field-sync-server SUPERSYNC_URL=http://localhost:1988
export BROWSER_BIN=/opt/pw-browsers/chromium CHROME_BIN=/opt/pw-browsers/chromium
npm run field-sync:server -- start         # needs Node and Postgres 14 or newer, no Docker
node tools/field-sync/known-faults.mjs     # all 43 have to be GREEN, ten minutes
```

The tool for the pairs (`pairs-tools/run.ts`) writes what it plays into `pairs-jobs.ts`. Take that back with
`git checkout` before you commit anything there.

## What is here

- **`today-for-comparison.sh <new folder>`** makes the version of today's sync that the attacks compare field
  sync with ("A"): `883f651c9f` with #12927 and #12944 as they were on 26 December. Until now it was only in
  the referee's container. Build it with the referee's `tools/referee/build.sh <new folder> today`. On
  30 December it gave the referee's verdict on each of the 14 days: 8 wrong, 6 right.
- **`attack3.mjs`**: five of the six scenes that the last round has to repair. All five are wrong with
  field sync, and right with `ENGINE=today`.
- **`replaced.mjs` and `replacer.mjs`**: one device replaces the data of an account, and either side is
  closed in between. A starting point for the check "a lost connection". Without `LIVE` and `OLD` the account
  has 2,200 rows, and only with more than 1,000 does a sync have several parts. `table.py` sums them up.
- **`count-days.py`** counts the known days of `bench-days.mjs` again, without the order of lists.
- **`count-pairs.py`** counts the pairs of changes again, from a `pairs.csv` or from what `pairs-tools/run.ts`
  wrote. With the `pairs.csv` of 30 December as second file, it names what was right then and is wrong now.
- **`trial-repairs.patch`**: a quick trial from 30 December, no finished repair. It was played on 180 pairs,
  among them all 59 that were red. 31 of these turned right, and no other pair turned red. Of the 22 that
  only field sync gets wrong, 3 are left: the last subtask is deleted, and the other device gives it a new
  title, a new estimate, or time. The deadline isn't in it.

```bash
cd docs/plans/2026-12-26-sync-three-questions/lead-tools
node attack3.mjs "" attack3.jsonl          # one and a half minutes
LIVE=30 OLD=5 node replaced.mjs "" replaced.jsonl && python3 -I table.py replaced.jsonl
git -C $FIELD apply $PWD/trial-repairs.patch
```

**Don't run three things at once on a small computer.** While three of them ran, the day h18 came out wrong
with today's sync, because the app repaired its data by itself. Alone, it was right three times out of three.

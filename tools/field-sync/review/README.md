# Looking for faults in field sync without a browser

Runs the trial's engine with the real reducers and archive services in Node. It needs the
trial's branch (`claude/field-sync-trial`) and an installed `node_modules`. What it found:
[the review](../../../docs/plans/2026-12-26-field-sync-trial-review.md).

```bash
cd tools/field-sync/review
node build.mjs                       # bundles the engine of this checkout, again after every change
node h-cycle.mjs                     # one finding, see the review for the names
node show.mjs p1x.txt                # a list of steps, and what every device shows
node fuzz2.mjs 7                     # random steps, the number is the seed
node campaign.mjs 1 200              # many short random sequences
node shrink.mjs log101.txt           # makes a failing list of steps shorter
node days.mjs 2 25 off               # 25 days, both devices offline during the day
node races.mjs 11                    # changes during a sync, a save or a start
BATCH=1 node build.mjs               # three rows per request, for faults between the parts
```

All findings are fixed except 8, which waits for #12927. In real browsers, 1 to 7 and 9 are
tested by `e2e/field-sync/review.spec.ts`.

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
FIXED=1 node build.mjs device.ts device-fixed.mjs   # with the reviewer's rough patches
```

`scenes.spec.ts` does findings 1 to 7 in real browsers.

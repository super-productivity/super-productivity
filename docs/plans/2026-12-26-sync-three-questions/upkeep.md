# Upkeep: would the simpler log have saved the fixes?

> **Status: Counted on 2026-12-26** by the upkeep session. The lead session checked the lists and totals, but not every verdict.

**No. 103 of the past year's 898 sync fixes would not have been needed. The limit is 240.** Field sync has 320, judged by the same standard. The verdicts are in [`upkeep-fixes.csv`](upkeep-fixes.csv).

| Not needed with                          | Simpler log | Field sync |
| ---------------------------------------- | ----------- | ---------- |
| All 898 fixes                            | 103 (11%)   | 320 (36%)  |
| Fixes to the product since July, 333     | 78 (23%)    | 182 (55%)  |
| Fixes for faults that users noticed, 161 | 15 (9%)     | 38 (24%)   |
| Fixes to recording and replaying, 101    | 0           | 62         |
| It would have made worse                 | 7           | 8          |

**Why so few:** the simpler log takes away the code that settles clashes. Recording, replaying, storing and cleaning up the log stay, and so do their faults. None of the 101 fixes to recording and replaying would have been saved.

**Would a kinder count change it?** No.

- 48 more fixes are only needed as long as released versions share the account. With them it's 151.
- Counting also what would only have to be right again in new code, it's 213.
- Sending the changed fields instead of the action could save at most the 62 fixes to recording and replaying that field sync saves. That makes about 165.

**What it would solve:** every "sync stopped" over several tasks at once that users reported.

**What it would make worse:** four faults come from doing changes again. An edit to an entry that was deleted elsewhere vanishes, an old deletion beats a newer edit, deleting a parent again takes a subtask with it that was moved there meanwhile, and work from before an import comes back.

**How sure:** the diffs of 226 fixes were opened, the others were judged by their message. A second reader who didn't know the first verdicts agreed on 60 of 60, but it was the same model with the same criteria. 16 of the 103 rest on things the experiment has never tried (imports, files).

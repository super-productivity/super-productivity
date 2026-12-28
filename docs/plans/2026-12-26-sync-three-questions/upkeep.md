# Upkeep: would the simpler log have saved the fixes?

> **Status: Counted on 2026-12-26** by the upkeep session. The lead session checked the lists and totals, but not every verdict.

**Some of them, but far fewer than field sync. 103 of the past year's 898 sync fixes would not have been needed. To make field sync unnecessary it would have to be 240.** Field sync has 320, judged by the same standard. The verdicts are in [`upkeep-fixes.csv`](upkeep-fixes.csv). For the 329 fixes where at least one of the two would change something, [`upkeep-reasons.csv`](upkeep-reasons.csv) says why, in one line each (two are missing).

| Not needed with                          | Simpler log | Field sync |
| ---------------------------------------- | ----------- | ---------- |
| All 898 fixes                            | 103 (11%)   | 320 (36%)  |
| Fixes to the product since July, 333     | 78 (23%)    | 182 (55%)  |
| Fixes for faults that users noticed, 161 | 15 (9%)     | 38 (24%)   |
| Fixes to recording and replaying, 101    | 0           | 62         |
| It would have made worse                 | 7           | 8          |

**Why so few:** the simpler log takes away the code that settles clashes. Recording, replaying, storing and cleaning up the log stay, and so do their faults. None of the 101 fixes to recording and replaying would have been saved.

**Against today's sync it is still a gain,** and that is what counts if field sync isn't chosen.

**Would a kinder count reach 240?** No.

- 48 more fixes are only needed as long as released versions share the account. With them it's 151.
- Counting also what would only have to be right again in new code, it's 213.
- Sending the changed fields instead of the action could save at most the 62 fixes to recording and replaying that field sync saves. That makes about 165.

**Where the rest comes from:** field sync saves 217 fixes that the simpler log doesn't. They are spread over seven areas, so no single further cut would reach the limit. Each fix is sorted once, by its main fault, and nobody has checked the sorting a second time.

| What it was about                                                                            |   Fixes | Noticed by users | Product, since July | Example                                                                             |
| -------------------------------------------------------------------------------------------- | ------: | ---------------: | ------------------: | ----------------------------------------------------------------------------------- |
| Recording and replaying actions                                                              |      56 |               12 |                  22 | `9e54b47`: time added back after idling never reached other devices                 |
| Replacing or joining whole data sets: imports, first connect, automatic repair, new password |      40 |                2 |                  25 | `c062f0b`: switching encryption on or off lost the archive                          |
| Vector clocks                                                                                |      34 |                1 |                   7 | `fdc942b`: a shortened clock made the server refuse uploads forever                 |
| SuperSync server: cleaning up the log, snapshots, storage limit, repeated uploads            |      33 |                0 |                  16 | `83a7e97`: the history of encrypted accounts was never cleaned up                   |
| Dropbox, WebDAV and folder files                                                             |      24 |                3 |                  17 | `0278b1e`: shortening the file cut a batch in half, so other devices missed changes |
| Applying the patches that conflict results are sent as                                       |      21 |                2 |                  11 | `c81cdef`: a subtask arrived, but its parent's totals stayed old                    |
| Storing and shortening the log on the device                                                 |       9 |                3 |                   6 | `715db68`: the local log grew without limit                                         |
| **Total**                                                                                    | **217** |           **23** |             **104** |                                                                                     |

**What it would solve:** every "sync stopped" over several tasks at once that users reported.

**What it would make worse:** four faults come from doing changes again. An edit to an entry that was deleted elsewhere vanishes, an old deletion beats a newer edit, deleting a parent again takes a subtask with it that was moved there meanwhile, and work from before an import comes back.

**How sure:** the diffs of 226 fixes were opened, the others were judged by their message. A second reader who didn't know the first verdicts agreed on 60 of 60, but it was the same model with the same criteria. 16 of the 103 rest on things the experiment has never tried (imports, files).

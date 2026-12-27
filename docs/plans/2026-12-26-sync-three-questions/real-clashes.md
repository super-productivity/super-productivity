# What really clashes on people's devices?

> **Status: Running since 2026-12-27.** No answer yet. This part was written before the fresh days were looked at.

**The way to count, chosen on 210 days that earlier sessions had played (seeds 7900 to 7999):** the chance that a day goes wrong grows with three numbers that the server can see on that day.

1. Ordinary tasks that a device sent again after a clash (`[TASK] LWW Update`), each task once per return.
2. The same for copies of repeating tasks (`rpt_…`).
3. How many numbers are missing, divided by ten.

Chance = 1 − e^−(a·first + b·second + c·third). The three weights are learned from days on which the truth is known. For the other two versions there are too few wrong days for weights of their own, so they get a share of today's.

**The test:** fresh days with the seeds from 30000 on. Learn without the travel days and predict them, then the other way round. The limits are those of the lead session: at most a third off for today's sync, and the true numbers of the other two within their ranges.

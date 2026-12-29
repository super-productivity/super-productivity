# The referee: the same days for every way

> **Status, 2026-12-29: field sync, repaired, missed the line of the 13 scenes and met the line of the 14 days.** B missed its line on 2026-12-28. The tables further down are about B before its repairs (`67a9c42`) and C before its last ones (`f2de9de`), unless they say otherwise.

## C after its repairs, `90ee1be6c7`

|                                   | Allowed                  | C                                       | A        |
| --------------------------------- | ------------------------ | --------------------------------------- | -------- |
| 13 new scenes from a fresh reader | 2 that only C gets wrong | **6** that only C gets wrong, 12 in all | 6 in all |
| 14 days that nobody had seen      | 1 wrong                  | **0** wrong                             | 8 wrong  |
| The 65 days                       |                          | 2 wrong, as before                      | 28 wrong |
| 11 old scenes that it got wrong   |                          | 6 are right now                         |          |

No sync stopped, and on the days no devices differed. The everyday one of the six: an appointment that is moved on one device and snoozed on the other loses its time and its bell. [All scenes, the rules and the raw output](referee-faults.md#the-third-attack-field-sync-after-its-repairs).

## B after its repairs, `cc6791ab8b`

|                                    | Before   | After                                                      |
| ---------------------------------- | -------- | ---------------------------------------------------------- |
| The nine faults to repair          | 9 wrong  | 0 wrong, but 2 of my 20 variants                           |
| The 65 days                        | 11 wrong | 10 wrong, none got worse                                   |
| Second attack, 13 scenes           |          | 13 wrong. A: 9, C: 2. Wrong with B and right with A: **4** |
| Beside the version before, 92 days |          | Devices never differ, before and after an update           |

**Over the 39 scenes from three readers: A 30 wrong, B 24, C 3** ([table](referee-faults.md#all-39-scenes-on-all-three)). None of them aims at C. [All scenes, the rules and what each one shows](referee-faults.md#the-second-attack-on-b-after-its-repairs). The rules were set before the reader began.

## Results

Wrong, in the running app. "Lost" means that something a person entered is gone where it should be. The others are odd: something comes back, or a number or place is wrong.

|                                                        | A: keep            | B: simplify        | C: replace       |
| ------------------------------------------------------ | ------------------ | ------------------ | ---------------- |
| 46 new days of people                                  | **20**, lost in 18 | **11**, lost in 10 | **2**, lost in 2 |
| 15 new days with an assistant                          | **5**, lost in 2   | **0**              | **0**            |
| 4 more days, written before B was read                 | 3                  | 0                  | 0                |
| Of these 65: devices stay different for good           | 15                 | 0                  | 0                |
| 17 scenes from what people do                          | 9                  | 4                  | 0                |
| 40 random days                                         | 6 of the 15 played | 0                  | 1, odd           |
| 12 scenes from reading C's code                        | 5                  | 3                  | 9                |
| 13 scenes from reading B's code                        | 8                  | 9                  | 1                |
| 13 scenes from reading A's code                        | 13                 | 2                  | 0                |
| 8 scenes with passwords, a backup and accounts         | 3                  | 4                  | 0                |
| **The 67 older days**, no fault                        | 12                 | **0**              | 1                |
| The same, 15% of the answers get lost                  | 12                 | 0                  | 1                |
| The same, app closed in 15% of the syncs ¹             | 13                 | 1                  | 5                |
| 13 older days with new seeds, and 7 with a wrong clock | 1 and 1            | 0 and 0            | 0 and 0          |
| The 13 with lost answers, and with the app closed ¹    | 1 and 2            | 0 and 0            | 0 and 0          |

- **B is clearly better than A and clearly worse than C** when two devices change the same thing. Most new days are built for that, so they are no rates for real life. [Each of the 65 days](referee-days.md) has its verdict.
- **B meets its limits:** 0 of the 67, where 3 were allowed, none of the 38 light, working and heavy days, and none of the 33 with faults, where 1 was. That leaves out a reminder that stays although the task moved, as for A and C. Counted, it is 3 of 67 for B, 13 for A and 4 for C.
- **B repeats A's faults and adds few.** 10 of its 11 wrong days are wrong with A too. But with B the devices always agree in the end. Only the start of a habit to avoid is B's own.
- **B isn't more fragile than today's sync.** A fresh reader attacked A's code too, with the same brief as B's. Over the 26 scenes of both: A 21 wrong, B 11, C 1. The rule was set before playing: "if B gets at most as many wrong as A, it isn't more fragile than today's sync. Then its builder repairs its own faults, and a second fresh reader attacks it."
- **A loses everyday changes,** also in the released v20.4.0. A plan with a bell or a link stays on one device if the other one renames the task later. A finished task is open again if the other one gives it a deadline later.
- **B's worst fault is rare but bad:** if the connection drops during the big upload of a password change, the app says that it failed. At its next start it sends it all the same and wipes what the other device has done since. Nobody is asked and the app keeps no copy. A lost answer at that moment locks the other device out.
- **C misses test 1:** it asks for no everyday case that loses data and 23 rules. The review found such cases, and there are 28 rules now (P3's count).
- **All faults that the readers found** are in [one list](referee-faults.md), with what is lost and who else has them.

¹ **I don't trust the rows with the app closed.** The scripts keep unsaved time outside the app, for B even during the sync. With a real timer of 31 to 43 seconds and the app ended in the middle of a sync, three tries each, A lost it every time, B twice and C never. A and B save a running timer every five minutes.

## B beside an app of today, in one account

| 46 days                                              | Wrong    | More than A alone                                 | Devices differ, of 50 |
| ---------------------------------------------------- | -------- | ------------------------------------------------- | --------------------- |
| A alone                                              | 20       |                                                   | 11                    |
| B on the computer, A on the phone                    | 22       | p04, p38                                          | 12                    |
| A on the computer, B on the phone                    | 10       | none                                              | 0                     |
| B on the computer, **released v19.3.1** on the phone | 25 of 45 | p04, p38 and four that v19 also gets wrong with A | 14                    |
| A on the computer, v19.3.1 on the phone              | 25 of 45 |                                                   | 12                    |

- **It works and is about as good as today.** Nothing stopped or crashed, and all changes were accepted.
- **One day is worse:** the computer with B deletes a project while the phone adds a task to it. The task then stays on the phone only, for good. The same with v19.3.1 and with A as the older app.
- **v19.3.1** is the released source with my test hook. One day needs a function that it doesn't have.
- **The new device at the end always ran the computer's app.** The phone is offline more often, which is why the direction matters.

## The MCP that can't read (P7's mailbox)

**It is no worse than one more ordinary device, and our server can't read a task.** Played on A: 5 of 15 days wrong with the computer open, the same as with an ordinary device, and 0 with only a phone. One gap: it can't change a repeating task before an app has made it. [Details](referee-mailbox.md).

## How it was measured

- **65 days, written down with the right result before anything was played** (`b2e0243`, `b00619d`). 14 are kept back. An earlier version of this page named four of them by mistake, so I wrote four new ones.
- **In the app:** two to four real browsers, the real server and encryption, the app's own services. At the end a new device joins, all are restarted, and one more change arrives. The order of lists and the start and end of work don't count.
- **A** is `883f651` with today's sync, #12927 and #12944. **B** is `67a9c42`. **C** is `14b8998`; the final `f2de9de` differs only in habit counts.
- **The same seeds** for all three: the first light 10+5, work 10+6, heavy 5+2, travel 8, week 5, restore, ahead, evening and subtask 4 each. The other seeds and all tools are in [`tools/referee`](../../../tools/referee/README.md).
- **Not quite the same effort:** a fresh agent each read the code of A, B and C. That gave 13, 13 and 12 scenes. The 8 with accounts aim at B, and C had a real timer as well. All ways played all scenes, and only the random days of A are fewer.

## How sure

- **Same verdict twice** on the 61 days for each way, on the scenes from A's code for A and B, and on those from B's code for B. Everything else ran once: the four newest days for A and C, the 67 days, the random days, the mixed accounts and the other scenes.
- **Two of A's days with lost answers** were played at midnight and got tasks of the wrong date. Played again, they are right, and that counts here.
- **Planted fault:** one step left out of each of A's 36 right days turned 31 red. In the other 5 it makes no difference to what counts as right.
- **A first count of B was void.** The test bench on its branch puts the running timer aside at every sync, and that looked like lost time. Now the player calls the app's own sync for all three, and a timer beside incoming changes is right with B: 62 of 62 seconds. The benches of A and C do nothing extra.
- **Three account scenes were changed after a first try.** p5 first asked that the phone is always asked about a restored backup. C keeps its work without a question, which is no worse, so now only silent loss counts. In p1 and p2, whoever is asked tries both passwords on both devices. A and C gained by that, B's verdicts stayed.
- **Not blind:** I knew the first review and A's weaknesses when I invented the days, but nothing about B.

## Not tested

Dropbox, WebDAV, OneDrive, folders, real phones, released versions other than v19.3.1 and v20.4.0, typing and dragging, a real server restore, the copies that the desktop and Android apps write by themselves, an MCP on B or C, and B's speed.

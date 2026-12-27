# The referee: the same days for every way

> **Status, 2026-12-27: A and C are played, the 67 older days too. Test 1 of field sync has not passed.** B isn't built into the app.

## Results

Wrong, in the running app. "Lost" means that something a person entered is gone where it should be, and nothing brings it back. The others are odd: something comes back, or a number or place is wrong.

|                                                    | A: keep            | C: replace       |
| -------------------------------------------------- | ------------------ | ---------------- |
| 46 new days of people                              | **20**, lost in 18 | **2**, lost in 2 |
| 15 new days with an assistant                      | **5**, lost in 2   | **0**            |
| Of these 61: devices stay different for good       | 14                 | 0                |
| Review: 17 scenes from what people do              | 9, lost in 8       | 0                |
| Review: 12 scenes from reading C's code, favours A | 5, lost in 3       | 9, lost in 5     |
| Review: random days                                | 6 of 15            | 1 of 40, odd     |
| 13 days of the older kind, new seeds, no fault     | 1                  | 0                |
| The same 13, 15% of the answers get lost           | 1                  | 0                |
| The same 13, app closed in 15% of the syncs        | 2                  | 0, see below     |
| 7 of them, the phone's clock 20 minutes ahead      | 1                  | 0                |

- **C is much better when two devices change the same thing.** Most of these days are built for that, so they are not rates for real life. Without a fault, both get the 10 light, working and heavy days right.
- **C misses test 1 all the same.** It asks for no everyday case that loses data and a list that stays at 23 rules. The review found such cases, and there are 28 rules now (P3's count).
- **Closing the app in the middle of a sync:** in the scripted days, 2 to 4 minutes of tracked time are missing on 4 of C's 67 days and 2 on one of A's, and seconds on many more of C's. I don't trust that comparison. The script books time in chunks of minutes, and after a restart it gives A back what A hadn't saved. In real time, three tries each with a timer running for 31 to 44 seconds, A lost all of it and C nothing. A saves a running timer every five minutes. The app was ended without a warning; I did not test an ordinary close.

## The 67 older days, repeated

The same seeds for both, one run each. No fault: A **12** wrong, C **1**, and neither gets one of the 38 light, working and heavy days wrong.

| Wrong of 67                    | A: keep | C: replace   |
| ------------------------------ | ------- | ------------ |
| No fault                       | 12      | 1            |
| 15% of the answers get lost    | 12      | 1            |
| App closed in 15% of the syncs | 13      | 5, see above |

- **The trial's numbers hold:** it had 13 and 1. A has one fewer since the tool answers "are you sure?" with yes.
- **C's one day** (travel 5) shows an old sum in a parent's estimate on one device.
- **Not counted, as in the trial:** a reminder that both keep and the single device drops. With it, A has 13 and C 4 without a fault.
- **Two days of A with lost answers were played at midnight** and came out wrong with tasks of the wrong date. Played again, they are right, and that is what counts here.
- **Seeds:** the first light 10+5, work 10+6, heavy 5+2, travel 8, week 5, restore, ahead, evening and subtask 4 each, as `bench-days.mjs` picks them.

## Faults of C that the second review found

All seen in real browsers, at least twice. Everyday way in: two devices, one of them offline for a while, except where noted.

| What a person does                                                                               | What they see                                   | Lost?          | A too? | Cure, my guess                                  |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------- | -------------- | ------ | ----------------------------------------------- |
| Deletes a task whose timer runs on the other device, both online                                 | It comes back, every time (6 of 6)              | Odd            | No     | Perhaps a rule of its own                       |
| Changes a series that counts from the day it is done, ticks its task elsewhere                   | The old rhythm                                  | Lost           | No     | A missing mark for rule 1                       |
| Rounds the same task's time up on both                                                           | 68 minutes, not 60                              | Wrong number   | No     | A missing entry for rule 11                     |
| Makes a subtask a task while its parent is archived elsewhere, restores the parent, puts it back | In no list on one device, archived on the other | Lost from view | No     | Clear an old mark. A long way in, five steps    |
| Renames a project, changes something else in its settings elsewhere                              | The old name                                    | Lost           | Yes    | Send only what changed                          |
| Ticks a task in the backlog, drags it to the list elsewhere                                      | Open again                                      | Lost           | Yes    | A missing mark for rule 1                       |
| Starts the phone offline with a clock an hour ahead, renames a task on both                      | The older name                                  | Lost           | Yes    | Remember how far the clock is off               |
| Deletes a series, ticks its task elsewhere                                                       | The series is back                              | Odd            | Yes    | The same missing mark                           |
| Deletes a finished task, finishes the day elsewhere                                              | Back in the archive                             | Odd            | Yes    | Extend an existing rule                         |
| Puts cards on the same board on both                                                             | One card gone                                   | Lost           | Yes    | Store the card, not the list: a rule for boards |
| Takes an appointment as a task with notes, takes it elsewhere too                                | Notes gone                                      | Lost           | Yes    | A missing mark for rule 1                       |

**Only in Node:** discarded tasks come back if a download is cut off after one device replaced an account of more than 1,000 rows; the archive stays empty if the app closes at one moment of taking the server's data; a time is lost between two time zones. **Only read:** an upload of more than 10 MB blocks sync.

**Do the faults dry up?** 14 while it was built, 11 in the first review, 1 while its fixes were tested, 15 in the second review. No. But they got milder: no sync stopped, no app failed to start, and the devices agreed except in one scene and one random day. Most are places that nobody had marked yet, not holes in the idea. There may be more of these: every action the app takes by itself can be one.

**The 11 fixes:** 1 to 7 and 9 pass their browser scenes. The fourth row gets around 1 and 3, and the cut-off download gets around 5. I didn't check 8, 10 and 11.

## What goes wrong with A

"Different" means that the devices never agree again. C gets all of it right, except boards and appointments.

- **Tasks:** a move under another task, 20 or 40 minutes of time, a plan, a link, a new name in the archive or a skipped day is gone if the other device changed the same task or series. Often different. A subtask that was moved to another task ends up in the archive with the old one. A new task or subtask is lost if the other device deletes or archives what it was in.
- **Others:** a board column, a card, a break, a habit's count, a setting, or a calendar's colour is gone.
- **With an assistant:** a person's tag or later date loses. A task moved to a new project is in no list on the phone.

## The MCP that can't read (P7's mailbox)

**It is no worse than one more ordinary device, and our server can't read a task.** Played on A with both fixes, on 2026-12-27, program and app from `d659a6b71a`.

| 15 days with an assistant       | Wrong                         | An ordinary device instead |
| ------------------------------- | ----------------------------- | -------------------------- |
| Computer open                   | 5, the same ones, and one gap | 5                          |
| Only a phone, closed or offline | 0, and the same gap           | 1, and the same gap ¹      |

- **The gap:** it can't rename a repeating task, or change one before an app has made it. With the computer open, it was told so.
- **Only the phone is better** because no second device changes things at the same moment. The requests wait and are then done on top of what the person did.
- **My ten scenes** (requests that wait past midnight, for three days or beside a running timer; a repeating task; a task archived or worked on since; two assistants; a deleted new task): all right, also with an ordinary device.
- **The app killed in the middle of the work:** 10 times while it had 60 new tasks, changes and logged time in hand, 6 times just after it had reported. In half of them a second device took over. Nothing was lost or doubled. But that second device had to wait, up to two minutes, until the server gave the work away again.
- **Was the assistant told the truth?** Yes, in everything I looked at. It heard "waiting" and later "done", or what was not done and why. What it believed at the end about titles, notes, done and archived matched the app in every run.
- **What our server sees:** I planted six texts, let the assistant read and change them, and searched all traffic, the files and 209 MB of memory in six encodings. None of them was there, nor the password or a key. Planted plain texts were found in all three places. It does see the assistant's token and the account's sign-in for sync, but not the ids of tasks.
- **Time per change with an app open:** 0.3 s or about 2.1 s, even with nothing else running. P7 has about half a second. I don't know if the 2 seconds come from my player.

**Not counted:** a new task without a date stays without one, while the app's own interface puts it into today. Nobody had asked for either. **Repaired in my player:** it closed the phone faster than the app could leave a copy, and the first 14 kills came before the work had begun.

**Not reached:** the moment between "sent" and "reported" on its own, a large account, a real assistant, real phones, cutting an assistant off.

¹ There my stand-in could rename the series, but the phone couldn't finish a copy that it didn't have yet.

## How it was measured

- **61 days, written down with the right result before anything was played** (`b2e0243`). Ten are kept back. An earlier version of this page named four of them by mistake, after C's fixes were pushed.
- **In the app:** two to four real browsers, the real server and encryption, the app's own services. At the end a new device joins, all are restarted, and one more change arrives. The order of lists and the start and end of work don't count.
- **A** is `883f651` with today's sync, #12927 and #12944. **C** is `14b8998`; the final `f2de9de` differs only in habit counts, and the timer scene was played on it.
- **Review:** I wrote 17 scenes and the random days from what people do. A fresh agent that knew no results read C's code and ran its engine in Node. I turned 12 of its cases into scenes. Nobody read A's code that way.
- **Seeds:** light 5000, 5001, 5018, 5022; work 5000, 5001, 5011, 5013; heavy 5000, 5004; travel 5000, 5001; week 5000. Clock: light 5000, 5001; work 5000, 5001, 5011; heavy 5000; travel 5000. Everything is in [`tools/referee`](../../../tools/referee/README.md).

## How sure

- **Same verdict twice** on the 61 days for each way, after three mistakes of mine were repaired. One day hung once with A.
- **Planted fault:** one step left out of each of A's 36 right days turned 31 red. In the other 5 it makes no difference to what counts as right.
- **Not blind:** I knew the first review and A's known weaknesses when I invented the days.
- **Wrong in the older tools:** `--fault=closed` did nothing. "Are you sure?" was always answered with no when a backup was restored; repaired, A gets 2 of 4 such days wrong, not 3, and C none.

## Not tested

Dropbox, WebDAV, OneDrive, folders, real phones, released versions in the same account, typing and dragging, a real server restore, an MCP on C.

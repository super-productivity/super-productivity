# The faults that the reviews found, for A, B and C

Part of [the referee's report](referee.md). Each review was done by a fresh agent that knew no results and read the code of one way. I turned its cases into scenes, wrote down the right result and played them in real browsers. "Everyday" means: two devices, one of them offline for a while.

## From reading B's code

Each seen at least twice with B. A and C played them once or twice.

| What a person does                                                                                                  | What they see with B                                                                              | Everyday? | Lost?              | A?                                | C?  |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------- | ------------------ | --------------------------------- | --- |
| Changes the password, the connection drops during the big upload, the app says it failed. The other device works on | At the next start its work is gone, on the server and on both. No question and no copy in the app | No        | **Lost**           | No                                | No  |
| Changes the password, the answer gets lost, both work on                                                            | The other device can read the account with neither password. It never syncs again                 | No        | **Sync stops**     | One new task lost, a copy is kept | No  |
| Adds a task while the other device uploads everything for a new password                                            | It is gone. No copy                                                                               | No        | **Lost**           | Yes, a copy is kept               | No  |
| Logs 30 minutes, the answer gets lost, then the password is changed elsewhere                                       | 60 minutes                                                                                        | No        | Wrong number       | No                                | No  |
| Corrects yesterday's time, the other device worked on the task today                                                | Today's hour is gone                                                                              | Yes       | **Lost**           | Yes                               | No  |
| Moves a task out of a project, the other device deletes the project, before or after                                | The moved task is gone                                                                            | Yes       | **Lost**           | Yes                               | No  |
| Makes a subtask a task, the other device deletes the old parent                                                     | It is gone                                                                                        | Yes       | **Lost**           | Yes                               | No  |
| Adds a link to a task and corrects its time, the other device archives it                                           | Neither is in the archive                                                                         | Yes       | **Lost**           | The link                          | No  |
| Deletes a task and takes that back, the other device wrote notes in it                                              | The old notes                                                                                     | Yes       | **Lost**           | Yes                               | No  |
| Makes a menu folder, the other device moves a project                                                               | The folder is gone                                                                                | Yes       | **Lost**           | Yes                               | No  |
| Types 8 glasses of water on both devices                                                                            | 16                                                                                                | Yes       | Wrong number       | No                                | No  |
| Opens a finished task again, the other device has archived it                                                       | It stays in the archive                                                                           | Yes       | Odd, one can argue | Yes                               | Yes |

**Right with B in spite of the reader's doubt:** several tasks deleted at once while one is edited; an hour on a subtask of a deleted task; a task added while the phone catches up on 400 or 1,500 changes, the app closed 0.1 to 0.5 seconds later; a backup restored beside unsent work; moving to another account.

**Only read, not played:** a device that is blocked for good after "use this device's data" with a lost answer; edits that lose their right order after a password change; accounts with more than 20 devices; two deadlines on one task; devices in different time zones.

**B's other faults, from my own days:** cards on one board, skipped days of a series, links, breaks, an appointment moved and rung elsewhere, a new name in the archive, folders, the start of a habit to avoid. A has all of them but the last. See [the days one by one](referee-days.md).

## From reading A's code

**How it will be read, set by the lead before anything was played:** "Over the 26 scenes from both readers together: if B gets at most as many wrong as A, it isn't more fragile than today's sync. Then its builder repairs its own faults, and a second fresh reader attacks it. If B gets more wrong, it stays on its branch, and the advice is not to finish it." Without the new scenes it stands at 8 for A and 9 for B.

**How the 13 cases are picked, also set before the reader's answer was there,** as I did it for B: in the reader's order, those that a person can meet and that my player can play and show. Left out are cases that the 65 days or older scenes already have, and those about passwords, a restored backup or another account, which went into scenes of their own for B. If fewer than 13 are left, I say so.

**Picked, before playing:** the reader's cases 2, 3, 4, 5, 6, 7, 11, 14, 15, 17 and 18, with two scenes each for 2 and 14, as B's reader's fourth case also gave several. Left out: 1, 8, 9, 10, 12, 13, 19 and 20, which a day or an older scene has already, and 16 and 21, which only change the order of a list. My player got four small new verbs for dragging and for folders. For B I had added none, and one of its cases, two deadlines on one task, was left out because the player can't show it.

**Played: A 13 of 13 wrong, B 2, C 0.** A and B twice with the same verdict, C once. All 13 hold on one device alone, no scene was changed afterwards, and with both devices online A gets all 13 right. The released **v20.4.0** on both devices also gets all 13 wrong, twice, with the same losses.

**Over the 26 scenes of both readers: A 21 wrong, B 11, C 1.** By the rule above, B isn't more fragile than today's sync.

| What a person does                                                                           | What they see with A                                              | Everyday?  | Lost?                      | B?              | C?  |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------- | -------------------------- | --------------- | --- |
| Plans a task for three o'clock with a bell, the other device renames it later                | Plan and bell only on the device that made them, for good         | Yes        | **Lost** elsewhere         | No              | No  |
| Attaches a link, the other device renames the task later                                     | The link is only on the device that made it, for good             | Yes        | **Lost** elsewhere         | No              | No  |
| Finishes a task, the other device gives it a deadline later                                  | Open again, everywhere                                            | Yes        | **Lost**                   | No              | No  |
| Finishes a subtask, the other device moves it to the top later                               | Open again, everywhere                                            | Yes        | **Lost**                   | No              | No  |
| Puts a task into the backlog, the other device renames it later                              | In the backlog on one device, in the list on the others, for good | Yes        | Odd                        | No              | No  |
| Adds a task and sorts the list, the other device sorts it later                              | The new task is in no list, except on one device, for good        | Yes        | **Lost from view**         | No              | No  |
| Renames a project, the other device sorts its list later                                     | The old name, everywhere                                          | Yes        | **Lost**                   | No              | No  |
| Deletes a task, the other device puts another task under it later                            | The other task is gone, everywhere                                | Yes        | **Lost**                   | No              | No  |
| Renames a menu folder, the other device drags a project into another folder later            | The old name, except on one device, for good                      | Yes        | Odd                        | Yes, everywhere | No  |
| Deletes a menu folder, the same                                                              | The folder is back, except on one device, for good                | Yes        | Odd                        | Yes, everywhere | No  |
| Gives a task a deadline and a day, the other device gives it another deadline later          | The day is only on the other device, for good                     | Less often | **Lost** elsewhere         | No              | No  |
| Deletes a series, the other device changes it later                                          | Gone on one device, there on the others, for good                 | Less often | Odd                        | No              | No  |
| Lets the day begin at four, at one in the night, the other device renames a task of that day | Sync stops and asks whose data to throw away ²                    | No         | **Lost, after a question** | No              | No  |

**A's alone:** 11 of the 13, all but the two with folders. **For good:** in 8 of the 13 the devices never agree again.

² My player keeps the account's data, so the new setting is lost. The other answer throws away the other device's changes.

**Not a perfect match with B's reader:** the same brief, but A's reader needed more text (630,000 against 410,000 tokens) in less time (6 against 8 minutes) and returned 21 cases against 24. Every case of A's reader that I played was real, for B 9 of 13. Four of A's cases needed the new verbs, so A was attacked a little more freely. Without the five scenes that use them, it stands at 16 wrong for A and 9 for B.

## The third attack: field sync after its repairs

Played version of C: `90ee1be6c7` of `claude/field-sync-self-test`, app and server. A is the same build as before (`883f651` with #12927 and #12944). Everything down to "Results" was committed before the reader had begun and before anything was played.

**The lines, set by the lead in `6fb753d919` before that:**

- **13 new scenes:** "At most 2 are wrong with field sync and right with today's sync. None of these stops the sync or takes more than what both devices had changed."
- **14 unseen days:** "At most 1 is wrong."
- A fault that is known and not repaired counts like any other.

**The reader:** a fresh agent with the brief of the last one, word for word but for the commit, the names and the idea of C. The idea is the paragraph from the trial plan that C's earlier reader had, too. It may also not read the lists of earlier faults, among them `tools/field-sync/own-test`, `known-faults.mjs`, `checks` and the end-to-end tests of field sync.

**Picking, counting and the two terms** "stops the sync" and "takes more": as in [the second attack on B](#the-second-attack-on-b-after-its-repairs), with C in the place of B.

**The 14 days:** committed, then played once on C and once on A. A day whose verdict surprises me is played again, and all runs are shown. They were played before, on `14b8998` and on A, and B's builder and C's never saw them. **The 65 days and the 11 scenes** that C got wrong are played once on C.

**What is compared:** the app of C is newer than that of A now. So "the same day on one device without sync" comes from the same source as the way that is judged: for C from `90ee1be6c7`, for A from A.

**Picked, before playing.** The reader returned 18 cases with 279,000 tokens in 6 minutes. The readers before it: 24, 21 and 24 cases, 410,000, 629,000 and 371,000 tokens, 8, 6 and 8 minutes.

- **In, twelve:** cases 1, 2, 3, 4, 5, 6, 11, 12, 13, 14, 15 and 18.
- **Filled up** with the first variant that the reader names, the one of case 1: only the bell is changed.
- **Out, because a day or an older scene has them:** 7 (b06), 8 (d03), 9 (p45, k11), 16 (f8) and 17 (w13). C got b06 and f8 wrong before.
- **Out, because nobody can meet it with this version:** 10, a released version in the same account. The two never see each other's changes. This build refuses the production server, where those accounts are, and the plan names locking old versions out as the price of field sync. If it counted, it would be a stopped sync and would miss the line on its own. So this is a decision that the lead should know of, and it was made before anything was played.

For case 6 there has to be a version before. It is the same source without the four settings that really came after v20.4.0, for C and for A. The archive and the history needed two more entries in my hook, so both apps were built anew from the same commits. The scenes are x01 to x11 in `attacks-c3.mjs` and y03 to y18 in `account.mjs`.

### Results of the third attack

| Line                                         | Allowed | Field sync |                     |
| -------------------------------------------- | ------- | ---------- | ------------------- |
| 13 new scenes, wrong with C and right with A | 2       | **6**      | **Missed**          |
| 14 unseen days, wrong with C                 | 1       | **0**      | Met. A gets 8 wrong |

In all, C gets 12 of the 13 scenes wrong and A 6. Each was played twice on both, with the same verdict every time.

| Scene | What a person does                                                                             | What they see with C                                                            | A?                                            | Counts? |
| ----- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------- | ------- |
| x01   | Moves an appointment to tomorrow at ten, the other device rings for today later and is snoozed | It is on today, without a time and without a bell. Neither device ever had that | Right                                         | **Yes** |
| x01b  | The same, but the other device only lets it ring earlier                                       | The same                                                                        | Right                                         | **Yes** |
| x02   | Moves a deadline to Friday, the other device closes the window with the old bell later         | The old deadline                                                                | Wrong too                                     |         |
| y03   | Both write in the same project note                                                            | One text is gone, without a word                                                | Wrong too                                     |         |
| y04   | Both write in the same task's notes, the one that wrote last had synced in between             | One text is gone, without a word                                                | One text is gone, but a banner names the task | **Yes** |
| x05   | Deletes the only subtask of a task on both devices                                             | Four hours, not two                                                             | Wrong too: one device shows none, for good    |         |
| y06   | Gets a version with a new setting that is on, then something new comes in                      | The setting is gone, on both                                                    | Right                                         | **Yes** |
| x11   | Compresses the archive on both devices                                                         | Tasks with subtasks have twice their time                                       | Right                                         | **Yes** |
| y12   | Copies the whole app to a second computer and goes on with both                                | 60 minutes, not 90                                                              | Wrong too                                     |         |
| y13   | Finishes a daily task on a laptop that wasn't used for days                                    | Right                                                                           | Right                                         |         |
| y14   | Deletes all tasks by mistake and opens "Restore from history"                                  | The history is empty                                                            | Wrong too: one entry, and it can't be opened  |         |
| y15   | Joins a large account with a new phone, the network goes after the first part                  | 965 of 965 tasks in the wrong project, until the next sync                      | Shows nothing yet                             | **Yes** |
| y18   | Somebody deletes the account's data on the server, the network goes at a bad moment            | A question, and an unsent task is gone. A copy is kept                          | Wrong too                                     |         |

- **No sync stopped.** "Takes more than what both devices had changed" applies to y06 and y15: nobody had touched that setting or those tasks. y15 heals with the next sync. For y06 the reader expects that a restart brings the setting back until the next news. I didn't check that.
- **It isn't close.** x01 and x01b are one fault. Counted as one, it is still 5. Without the two rare ones, x11 and y15, too, it is 3.
- **What kind of faults:** mostly no longer lost texts and tasks, but side effects. One action marks a field as changed that the person didn't touch (x01). A sum that both devices work out counts twice (x05, x11). Something that the app adds by itself isn't in the rows (y06).
- **Do they dry up?** Not yet. 14 while it was built, 11, 1, 15, 31 while the self-test was prepared, and now 18 cases, of which I played 12 and one variant. Only one of these was not real. There are fewer than from the readers before, and they lie further from ordinary use, except x01, x02, y03 and y04.
- **Where C is strong:** on whole days. It gets all 14 right that nobody had seen, and none of its devices ever differ.

### The 65 days and the 11 old scenes on the repaired field sync

- **65 days: 2 wrong, as before,** p14 (two cards on a board) and p23 (notes on an appointment). A has both as well. The other 63 are right.
- **11 scenes that it got wrong: 6 are right now, 5 are not.**

| Now right                                                | Still wrong, and wrong with A too                       |
| -------------------------------------------------------- | ------------------------------------------------------- |
| The deleted task whose timer runs elsewhere (3 of 3)     | f2: a project's new name and another setting of it      |
| f3: a series that counts from the day it is done         | f6: ticked in the backlog, dragged elsewhere            |
| f3b: a deleted series, ticked elsewhere                  | f7: a deleted finished task, the day finished elsewhere |
| f5: a subtask made a task, its parent archived elsewhere | p14: two cards on the same board                        |
| f8: a clock that is an hour ahead                        | p23: an appointment taken on both                       |
| f9: time rounded up on both                              |                                                         |

All four that only C had are repaired.

[The raw output](referee-raw/third-attack/README.md) is on this branch.

## All 39 scenes on all three

**Wrong: A 30, B 24, C 3.** The scenes come from three fresh readers with the same brief, 13 each. The first two sets were played on B as it was before its repairs (`67a9c42`), the third on the repaired version (`cc6791a`). A is the same build throughout, and so is C (`f2de9de`). Set by set, A and B were played twice, except A on the first set, which it played once, as C did all. C played what it got wrong in the third set a second time, with the same result.

| Scene | What crosses                                                            | A         | B           | C         |
| ----- | ----------------------------------------------------------------------- | --------- | ----------- | --------- |
|       | **From B's code, first reader, B before the repairs**                   | **8**     | **9**       | **1**     |
| b01   | Yesterday's time is corrected, the other device tracked today           | **wrong** | **wrong**   | right     |
| b02   | A task is moved out of a project, which is deleted elsewhere afterwards | **wrong** | **wrong**   | right     |
| b03   | The same, but deleted before                                            | **wrong** | **wrong**   | right     |
| b04   | A subtask becomes a task, its old parent is deleted elsewhere           | **wrong** | **wrong**   | right     |
| b05   | A link and a corrected time on a task that is archived elsewhere        | **wrong** | **wrong** ¹ | right     |
| b06   | A task is opened again that is archived elsewhere                       | **wrong** | **wrong**   | **wrong** |
| b07   | Five are deleted at once, the first is changed elsewhere                | right     | right       | right     |
| b08   | Deleted and undone, with new notes from elsewhere                       | **wrong** | **wrong**   | right     |
| b09   | A new folder, and a project dragged elsewhere                           | **wrong** | **wrong**   | right     |
| b10   | A task is deleted, an hour was tracked on its subtask                   | right     | right       | right     |
| b11   | The same number of glasses is typed on both                             | right     | **wrong** ¹ | right     |
| b12   | A task is added while the phone catches up, then the app closes         | right     | right       | right     |
| b13   | Both count glasses and rename the same task                             | right     | right       | right     |
|       | **From A's code, B before the repairs**                                 | **13**    | **2**       | **0**     |
| c01   | Planned with a bell, renamed elsewhere                                  | **wrong** | right       | right     |
| c02   | A link, renamed elsewhere                                               | **wrong** | right       | right     |
| c03   | Finished, a deadline from elsewhere                                     | **wrong** | right       | right     |
| c04   | A subtask is finished, and moved elsewhere                              | **wrong** | right       | right     |
| c05   | Put into the backlog, renamed elsewhere                                 | **wrong** | right       | right     |
| c06   | A new task, and the list sorted on both                                 | **wrong** | right       | right     |
| c07   | A project is renamed, its list sorted elsewhere                         | **wrong** | right       | right     |
| c08   | A task is put under one that is deleted elsewhere                       | **wrong** | right       | right     |
| c09   | A folder is renamed, a project dragged elsewhere                        | **wrong** | **wrong**   | right     |
| c10   | A folder is deleted, a project dragged elsewhere                        | **wrong** | **wrong**   | right     |
| c11   | A deadline and a day, another deadline elsewhere                        | **wrong** | right       | right     |
| c12   | A series is deleted, and changed elsewhere                              | **wrong** | right       | right     |
| c13   | The start of the day is changed at night                                | **wrong** | right       | right     |
|       | **From B's code, second reader, B repaired**                            | **9**     | **13**      | **2**     |
| d01   | Both type a task's time for the same day                                | right     | **wrong**   | right     |
| d02   | A new folder, another folder closed elsewhere                           | **wrong** | **wrong**   | **wrong** |
| d03   | Notes on a subtask, its parent was deleted elsewhere                    | **wrong** | **wrong**   | right     |
| d04   | Two hours on a subtask, its parent was deleted elsewhere                | **wrong** | **wrong**   | right     |
| d05   | Three hours on a task in a project deleted elsewhere                    | **wrong** | **wrong**   | right     |
| d06   | Three are deleted at once, the second is changed elsewhere              | right     | **wrong**   | right     |
| d07   | Both rename a column of the same board                                  | **wrong** | **wrong**   | right     |
| w06   | A phone with tasks of its own signs in                                  | **wrong** | **wrong**   | **wrong** |
| w08   | Both add a line to the same notes                                       | right     | **wrong**   | right     |
| w13   | The account's data is deleted on the server                             | **wrong** | **wrong**   | right     |
| w14   | A later name, and a new password                                        | **wrong** | **wrong**   | right     |
| w15   | A new phone without an archive replaces the account                     | **wrong** | **wrong**   | right     |
| w17   | A task is put away while news comes in                                  | right     | **wrong**   | right     |

¹ Right with the repaired version. The other scenes of the first two sets were not played on it.

The two sets from B's code aim at B, the one from A's code at A, and none at C. So the totals compare A with B only roughly, and C comes off too well: the reader of its own code, whose 12 scenes are [below](#from-reading-cs-code), got it wrong in 9.

**How close the miss is.** Not a landslide, and not a coin toss either. Four scenes count against B, two were allowed. Two of the four are plain losses that a person can meet on an ordinary day: a typed time, and a task deleted together with others. The other two are weaker. In one, today's sync loses the same text and only says so, and in the other a rare moment hides a task for a while. If both weak ones were gone, B would stand exactly on the line. If one were, it would still miss. What weighs more for me is something else: a second reader found just as many cases as the first, 24, although nine faults had been repaired in between. All 13 scenes from them went wrong. The repairs hold, but the next faults were there. The same is true of today's sync, where all 13 went wrong as well. So the miss doesn't show that today's sync is better. In 9 of these 13 it fails too, and over all 39 it fails more often. It shows that the simpler sync isn't finished, and by the rule there is no third round.

## The second attack on B, after its repairs

Repaired version: `cc6791ab8b`. Everything in this part down to "Results" was committed before a reader had answered and before anything was played.

**The line, set by the lead in `6d0d52a7b0` before the repairs began:** "The simpler log is robust enough if at most 2 of the 13 go wrong where today's sync is right, and if none of these stops the sync or takes more than what both devices had changed. Otherwise it stays on its branch, and today's sync stays. There is no third round."

**The reader:** a fresh agent with the brief of the first two, word for word but for the commit. It may also not read `tools/simple-sync` and `tools/field-sync/review`, where earlier faults are written down.

**Picking 13 scenes:** in the reader's order, what a person can meet and what my player can play and show. Left out is what a day or an older scene has already. Passwords, backups and other accounts are in this time. Small new verbs are allowed, as for A. If fewer than 13 cases are left, second variants that the reader names fill up, in the same order. If that isn't enough, I say so and don't invent any.

**Counting:**

- Each scene is played twice on B and twice on A, and checked on one device where that is possible. If the two runs of one way differ, a third one decides, and the report says so.
- A scene counts against B if B is wrong and A is right.
- **"Stops the sync":** at the end, a change made on one device no longer reaches the other, or someone has to throw away one side's data before it does.
- **"Takes more than what both devices had changed":** something is lost or changed that only one of them, or none, had touched. A task counts as touched by both if one changes it and the other changes, moves, archives or deletes it or what it is in.
- A scene is only changed for a mistake in the scene itself. Then both ways play it again, and the report says so.

**The repairs:** each of the nine scenes twice as it was, and in variants of my own, also twice. A repair with a wrong old scene counts as not done. Wrong variants are named.

**The 65 days:** once, and a day whose verdict changed a second time. **Two versions side by side:** the 46 days, both ways round. They are compared as they are at the end of the day, then both devices are updated to `cc6791ab8b`, sync, and are compared again.

**Picked, before playing.** The reader returned 24 cases with 371,000 tokens in 8 minutes. For comparison: B's first reader 24 cases, 410,000 tokens, 8 minutes; A's reader 21 cases, 629,000 tokens, 6 minutes.

- **In, ten:** cases 3, 6, 7, 8, 13, 14, 15, 16, 17 and 19.
- **Filled up** with the first three second variants that the reader names, in its order: of 1 (both type a time), of 2 (a folder is only closed) and of 3 (the other direction).
- **Out, because a day or an older scene has them:** 1, 2, 4, 5, 9, 10, 11 and 18.
- **Out, because they only change an order or the hours of work, which don't count:** 12, 22 and 24.
- **Out, because my player can't play or compare them:** 20 needs a change that an older version makes by itself and has no counterpart on A alone, 21 needs a crash between two exact writes, and 23 has no known way in.

The scenes are d01 to d07 in `attacks-b2.mjs` and w06, w08, w13, w14, w15 and w17 in `account.mjs`.

### Results of the second attack

**The line is missed: 4 of the 13 are wrong with B and right with A, and 2 were allowed.** All 13 are wrong with B, 9 with A. Every scene was played twice on each, with the same verdict. C gets 2 wrong, d02 and w06: one of the two projects falls out of the new folder, and it asks the same question on signing in.

| Scene | What a person does                                                                                             | What they see with B                                               | A?                                            | Counts? |
| ----- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------- | ------- |
| d01   | Both type a task's time for the same day, the one that typed first syncs last                                  | The older number                                                   | Right                                         | **Yes** |
| d02   | Makes a folder with two projects, the other device only closes another folder later                            | The new folder is gone                                             | Wrong too                                     |         |
| d03   | Deletes a task with subtasks, the other device writes notes in a subtask later                                 | The notes are gone                                                 | Wrong too                                     |         |
| d04   | The same, but works two hours on a subtask, and the deleting device syncs last                                 | The two hours are gone                                             | Wrong too                                     |         |
| d05   | Deletes a project, the other device works three hours on a task in it later                                    | Hours and notes are gone                                           | Wrong too                                     |         |
| d06   | Deletes three tasks at once, the other device writes notes in the second later, the deleting device syncs last | That task and its notes are gone                                   | Right                                         | **Yes** |
| d07   | Renames a column of a board, the other device renames another one later                                        | The first new name is gone                                         | Wrong too                                     |         |
| w06   | Signs in to an account on a phone that has tasks of its own                                                    | A question, and one side's tasks go. A copy is kept                | Wrong too                                     |         |
| w08   | Both add a line to the same notes                                                                              | One text is gone, without a word                                   | One text is gone, but a banner names the task | **Yes** |
| w13   | Somebody deletes the account's data on the server, a device has an unsent task                                 | A question, and the task is gone. A copy is kept                   | Wrong too                                     |         |
| w14   | Renames a task, the other device renames it later, then the password is changed                                | The older name                                                     | Wrong too, after a question and with a copy   |         |
| w15   | A new phone without an archive decides that its data counts                                                    | The old computer keeps its archive, the others have none, for good | Wrong too                                     |         |
| w17   | Puts a finished task away while news comes in                                                                  | On that device it is in no list and not in the archive             | Right                                         | **Yes** |

- **No sync stopped.** "Takes more than what both devices had changed" applies to w17: only one device had touched that task. But it isn't gone for good. The other device has it, and it comes back as soon as another device changes something. Two more syncs and a restart don't bring it back. It happens at 1 of 8 moments, each time.
- **How close it is:** w08 is about a missing word, and w17 is a rare moment. Without one of them it is still 3. Without both it would be 2. The rules don't allow dropping any.
- **One scene was repaired:** in the first two runs of w15 the phone took the server's data, because my player didn't know that dialog. As written, it was then played twice on both. It is wrong with both and changes nothing for the line.

### Are the nine faults repaired?

**Yes, in the scenes that the builder knew:** p1, p2, p4, p7, b05, b11, p38, p04 beside today's sync in both directions, and the end-to-end test of #10215 are all right, twice. That test fails on the version before (5 minutes, not 6) and passes on today's sync.

**Of my 20 variants, 18 are right twice and 2 are wrong twice:**

- **v5c, typed numbers:** the phone counts two glasses, the computer types 8 later without having seen that. B says 10, today's sync 8. Three other variants of typing and counting are right.
- **v9b, a deleted project beside today's sync:** the computer with B deletes a project, the phone with today's sync moves an existing task into it. The task is then on one device only, for good. The other way round it is right, and so is a new task with a subtask.

All nine variants with passwords are right with B. Today's sync gets 5 of those 9 wrong.

### Did anything get worse?

No. **10 of the 65 days are wrong, 11 before.** Of the 51 known days 7, before 8: only p38 changed, and it is right now. Of the 14 that are kept back 3, before 3. The other 64 days show exactly the same as before. The devices never differ.

### Two versions side by side

`cc6791ab8b` on one device and `67a9c428ec` on the other, both ways round:

|                                                   | Days | Devices differ before the update | After it |
| ------------------------------------------------- | ---- | -------------------------------- | -------- |
| The 46 days, twice                                | 92   | 0                                | 0        |
| 24 scenes, those of the repairs among them, twice | 48   | 0                                | 0        |

- **Why not:** in all of these, the device that syncs later works out the result, and the others take it over. So the devices agree, but which version that was decides the result: 16 glasses or 8, 30 minutes or 35.
- **The update corrects nothing.** A wrong result of the older version stays.
- **What this doesn't show:** versions that differ in how they read what is in the log already, not only in how they redo their own changes.

## From reading C's code

All seen at least twice with C. B played them once.

| What a person does                                                                               | What they see                                   | Lost?          | A too? | B?           | Cure, my guess                                  |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------- | -------------- | ------ | ------------ | ----------------------------------------------- |
| Deletes a task whose timer runs on the other device, both online                                 | It comes back, every time (6 of 6)              | Odd            | No     | Not played ¹ | Perhaps a rule of its own                       |
| Changes a series that counts from the day it is done, ticks its task elsewhere                   | The old rhythm                                  | Lost           | No     | No           | A missing mark for rule 1                       |
| Rounds the same task's time up on both                                                           | 68 minutes, not 60                              | Wrong number   | No     | No           | A missing entry for rule 11                     |
| Makes a subtask a task while its parent is archived elsewhere, restores the parent, puts it back | In no list on one device, archived on the other | Lost from view | No     | No           | Clear an old mark. A long way in, five steps    |
| Renames a project, changes something else in its settings elsewhere                              | The old name                                    | Lost           | Yes    | No           | Send only what changed                          |
| Ticks a task in the backlog, drags it to the list elsewhere                                      | Open again                                      | Lost           | Yes    | Yes          | A missing mark for rule 1                       |
| Starts the phone offline with a clock an hour ahead, renames a task on both                      | The older name                                  | Lost           | Yes    | No           | Remember how far the clock is off               |
| Deletes a series, ticks its task elsewhere                                                       | The series is back                              | Odd            | Yes    | Yes          | The same missing mark                           |
| Deletes a finished task, finishes the day elsewhere                                              | Back in the archive                             | Odd            | Yes    | Yes          | Extend an existing rule                         |
| Puts cards on the same board on both                                                             | One card gone                                   | Lost           | Yes    | Yes          | Store the card, not the list: a rule for boards |
| Takes an appointment as a task with notes, takes it elsewhere too                                | Notes gone                                      | Lost           | Yes    | No           | A missing mark for rule 1                       |

¹ B gets the scripted day right. In real time I only played it on A and C.

**C, only in Node:** discarded tasks come back if a download is cut off after one device replaced an account of more than 1,000 rows; the archive stays empty if the app closes at one moment of taking the server's data; a time is lost between two time zones. **Only read:** an upload of more than 10 MB blocks sync.

**Do the faults of C dry up?** 14 while it was built, 11 in the first review, 1 while its fixes were tested, 15 in the second review. No. But they got milder: no sync stopped, no app failed to start, and the devices agreed except in one scene and one random day. Most are places that nobody had marked yet, not holes in the idea. There may be more of these: every action the app takes by itself can be one.

**The first review's 11 fixes:** 1 to 7 and 9 pass their browser scenes. The fourth row gets around 1 and 3, and the cut-off download gets around 5. I didn't check 8, 10 and 11.

## What goes wrong with A

- **Tasks:** a move under another task, 20 or 40 minutes of time, a plan, a link, a new name in the archive or a skipped day is gone if the other device changed the same task or series. A new task is lost if the other device deletes or archives what it was in.
- **Others:** a board column, a card, a break, a habit's count, a setting, or a calendar's colour is gone.
- **With an assistant:** a person's tag or later date loses. A task moved to a new project is in no list on the phone.

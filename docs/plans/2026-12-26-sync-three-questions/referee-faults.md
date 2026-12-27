# The faults that the reviews found, for B and C

Part of [the referee's report](referee.md). Each review was done by a fresh agent that knew no results and read the code of one way. I turned its cases into scenes, wrote down the right result and played them in real browsers. "Everyday" means: two devices, one of them offline for a while. Nobody read A's code that way, so A surely has faults that aren't here.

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

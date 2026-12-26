# The referee: the same days for every way

> **Status: Way A is played. Way C waits** for the fixes of its 11 faults. B isn't built into the app. This page is updated after each step.

## Results

How many days came out wrong:

|                                                                  | A: keep                      | C: replace |
| ---------------------------------------------------------------- | ---------------------------- | ---------- |
| 46 new days of people                                            | **20**, the same in two runs |            |
| 15 new days with an assistant                                    | **5**, the same in two runs  |            |
| Of these 61: the devices stay different for good                 | 14                           |            |
| 13 days of the older kind, new seeds, no fault                   | 1                            |            |
| The same 13, 15% of the answers get lost (2 to 48 hits a day)    | 1                            |            |
| The same 13, app closed in 15% of the syncs (2 to 43 hits a day) | 2                            |            |
| 7 of them, the phone's clock 20 minutes ahead                    | 1                            |            |

- **These are not rates for real life.** Nearly every new day is built so that two devices change the same thing before they have seen each other. On the 10 light, working and heavy days without a fault, A got nothing wrong.
- **Faults of the network or the clock hardly hurt A** once both fixes are in. The one day that is wrong in each row (travel 5000) is also wrong without a fault. Closing the app added one: 3 minutes of tracked time were gone, three times out of three.
- **What hurts A is two devices changing the same thing.** It keeps one side. Often the losing device goes on showing its own version, and nobody is told.

## What goes wrong with A

"Gone" is gone on every device. "Different" means that the devices never agree again.

| One device … while the other …                                              | Result with A                                                 |
| --------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Puts a task under another one, tracks time on it                            | It stays where it was                                         |
| Makes a subtask a task of its own, archives the parent                      | The open task is in the archive                               |
| Moves a subtask, logs 40 minutes on it                                      | 40 minutes missing, different                                 |
| Corrects yesterday's time, logs 20 minutes today                            | Today's 20 minutes gone                                       |
| Takes a task from the backlog and plans it, renames it                      | Still in the backlog, different                               |
| Moves an appointment to tomorrow, dismisses today's bell                    | Still today, no bell, different                               |
| Deletes a task and undoes it, ticks its subtask                             | Not ticked on one device, different                           |
| Renames a task in the archive, restores it                                  | Old name                                                      |
| Attaches a link, attaches another one                                       | One link missing, different                                   |
| Writes in a note, moves or pins it                                          | Text missing, different                                       |
| Takes an appointment as a task and adds notes, takes it too                 | Notes missing, different                                      |
| Skips a day of a repeating task, skips another one                          | One of them comes anyway                                      |
| Puts a task into one section, into another                                  | It is in both                                                 |
| Adds a board column or a card, renames the board or adds a card             | Column or card gone                                           |
| Makes a folder, makes another one                                           | One folder gone                                               |
| Counts a habit, sets its goal                                               | Today's count missing, different                              |
| Takes a break, takes one too                                                | One break gone                                                |
| Changes a setting, another one in the same section; the same for a calendar | One change missing, different                                 |
| **Assistant** plans the week, a person moves a task later                   | The person's own device shows the assistant's date, different |
| **Assistant** moves tasks to a new project, the phone works on one          | On the phone, that task is in no list any more. Different     |
| **Assistant** splits a task, the computer tracks time on it                 | The devices show the 40 minutes in different places           |
| **Assistant** gives ten tasks a tag, the phone gives two another one        | The phone's tag is gone                                       |

Right with A, among others: a phone that was off for two weeks, a new phone, 10,000 tasks, power loss while tracking, copying a project, 40 and 100 tasks at once by the assistant, archiving with notes added elsewhere, a day that begins at four.

## How it was measured

- **Days:** 61, written down with the right result before anything was played (commit `b2e0243`). Ten are kept back; only their hash is pushed. If two results are fine, that was written down first as well. The [list](../../../tools/referee/days.mjs) has each in one line.
- **In the running app:** two to four real browsers, the real server, real encryption. Every step goes through the app's own services, the assistant through the app's own interface for other programs. Devices sign in as the dialog does.
- **At the end** everybody comes back, a new device joins, all are restarted, and one more change arrives. Then each device is compared with what was written down, with the same day on one device without sync, and with the others. The order of lists and the exact start and end of work don't count.
- **A** is the trial's branch at `883f651` in its build with today's sync, plus #12927 and #12944.
- **Older days:** light 5000, 5001, 5018, 5022; work 5000, 5001, 5011, 5013; heavy 5000, 5004; travel 5000, 5001; week 5000. Clock: light 5000, 5001; work 5000, 5001, 5011; heavy 5000; travel 5000.

## How sure

- **Same verdict twice:** all days of A had the same verdict in two runs, after two mistakes of the referee were repaired in between (they had turned two days red). One day hung once and was right when played again.
- **Planted fault:** I left one step out of each of the 36 days that A gets right. 31 turned red. In the other 5 the missing step makes no difference to what counts as right, such as a task added to a project that is deleted anyway.
- **I am not blind.** I knew the first review's 11 faults of C and the known weaknesses of A when I invented the days. No day repeats one of the review's scenes, but 3 come near one: restoring a task, making a task a subtask, a habit to avoid.

## Found in the older measurements

- **`--fault=closed` did nothing** in any committed version of the tool. It is written now, and each day counts its hits.
- **The older days counted habits as before #12927,** so with the committed tool that fix can't work. It turned an ordinary day of A red. Repaired in my copy.
- **Their devices sign in by a short cut** that skips the full copy which the app sends when a password is chosen. With it, a joining device resets the others' settings. With the real dialog it doesn't.
- **After a restart, the first sync can do nothing** and report that all is well, because the app hasn't loaded its provider yet. The app waits for that, the older days don't.

The changes are in [`old-days.patch`](../../../tools/referee/old-days.patch).

## Not tested

- Dropbox, WebDAV, OneDrive and folders. Phones: "phone" is a browser here. Released versions in the same account.
- Typing and dragging: steps call what the buttons call, so faults of the screens don't show.
- The WebSocket's own timing: the player says when a device gets news.
- A real server restore, and P1's real MCP. The assistant is one more copy of the app.

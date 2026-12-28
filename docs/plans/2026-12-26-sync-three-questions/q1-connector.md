# Can an assistant read and change tasks while every app is closed?

> **Yes, and it works with today's sync.** Branch `claude/connector-full-access`, off by default, tried with invented accounts only. One of the eight limits is missed: it is 5,520 lines with tests instead of 5,000. Nobody has tried it with the real Claude app yet.

**How it works.** After a change, the app leaves a locked copy of the tasks on the server. The key for it comes with the assistant's access token. During a call the server opens the copy in memory, answers, and forgets both. What the assistant changes is stored locked and shows in every later answer. The next app that opens carries it out with the app's own code.

## The limits

| Limit                                               | Measured                                                                                                                                                                                                                                                              |                 |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| **No app open**                                     | 24 scenarios, each with the phone and with the computer opening first, and 55 random days with up to 6 days closed. No answer lacked an earlier change, and every device had what was told. More below                                                                | met, one remark |
| **Up to date:** closed 2 s after a change           | 100 of 100 in the browser, 100 of 100 in the desktop app                                                                                                                                                                                                              | met             |
| **Full access**                                     | 14 tools and one to take back what is waiting; up to 100 entries at once                                                                                                                                                                                              | met             |
| **Fast:** 95% within 1 s / 5 s                      | 1,000 + 5,000 tasks: 0.07 s. 10,000 + 20,000: 0.23 s. First call after a restart: 0.12 s and 0.28 s                                                                                                                                                                   | met             |
| **Small:** 50 people, 1 core, 1 GB, sync 10% slower | 0.22 cores, 177 MB, the sync isn't slower                                                                                                                                                                                                                             | met             |
| **Private**                                         | A test looks for the key and the text in the whole database. That no log has task text was only checked by reading                                                                                                                                                    | met             |
| **Safe**                                            | An attack got text out in three ways. They are closed, each with a test                                                                                                                                                                                               | met             |
| **Simple:** 5,000 lines                             | **5,520, or 4,920 without comments and empty lines.** The smallest useful version (read, add, change, finish) needs about 4,600 (estimate). No app release forces a server release, but if the app gets a new rule, answers can be a little off until an app was open | **missed**      |

- **The remark:** with an ordinary second device in the assistant's place, 11 of the 55 days end with a difference between the devices; with the connector 10. A real difference, such as a lost date, happens on 7 days with the second device and on 1 with the connector, which is one of the 7. The other 9 are only the order of Today. On three of them, the second device had no difference.
- **One scenario goes wrong with both:** the assistant and the person add the same repeating task on a new day, and an hour tracked offline is missing on the other devices.
- **Closed faster than that:** after 0.6 s the browser still had 20 of 20, **after 0.3 s none, and the answer doesn't say so,** because nothing had left the device yet. The desktop app finishes sending when it quits: 20 of 20 after 0.1 s.
- **Phones** (from the code, never run): Android and iOS give the app a moment when it goes to the background. It syncs for at most 20 s and then leaves the copy. If the system kills it before that, the last change is missing. What Android runs without the app can't read the tasks, so it can't leave a copy.

## What a person notices

**With every app closed**

- A change shows on a device when an app opens there. Issues, calendars and plugins don't update until then.
- A time that the assistant plans gets its reminder only then. A phone may still remind of a task that is finished.
- Repeating tasks are there every morning, but only for 14 days after an app was last open.
- What somebody did offline is unknown to the assistant. If both changed the same thing, the person's version stays, and the next answer says so.

**With an app open,** it does the change within seconds. The rest is as with a second device.

**What a person can do and the assistant can't:** change tasks that are linked to an issue, shared, or shown in a calendar by a plugin; plan a time or day while such a plugin copies plans; reminders, attachments, colours, boards, habits, order and settings; start or stop the clock (it can add time); move a subtask to another parent, or a repeating task to another project; undo what an app has begun.

## What the server can see

- **During a call:** titles, notes, plans, tracked time, projects, tags and, if needed, the archive. Also the question and the answer. While somebody connects an assistant, it keeps the key in memory for up to ten minutes.
- **Always:** how large the copy is, when it came, how many changes wait.
- **Never:** the password, settings, access to issue trackers, attachments.
- **Somebody who steals the database** can open nothing. **Who takes over the running server** can read the tasks of everybody whose assistant calls meanwhile, and ask their apps for changes. The apps check each one, so nothing goes to an issue or calendar. **Who steals a token** can do what that connection may, until it is removed.
- **The least it has to see:** with the normal Claude app, the question and the answer. Without a program on the assistant's side it also has to open the copy to find the answer.

## The attack

A fresh reviewer with only the code and the task found 18 faults. The worst: a small upload that unpacks to gigabytes stopped the server, a title could load a picture from a foreign server, and three ways to a day that a calendar would have shown. After the repairs, everything was played again. Left are:

- A rule of the Automations plugin can still send a new task somewhere. The person made that rule.
- If an app stops in the middle of several changes, the rest can't be taken back, and added time may be refused. The assistant is told.
- What came of a change is told once. If that answer gets lost, it isn't repeated.
- A task may come back if it is deleted while a second device takes over from one that crashed (thought through, not seen).

**Today's live connector has one of the faults, too:** a title with `<img …>` that an assistant adds is shown as a picture in some messages of the app. That isn't repaired there.

## With the new sync (one row per entry)

Judged from its code at `f2de9de`, nothing built. The number is an estimate.

- **Falls away:** the separate copy and its freshness checks, because the locked rows are always on the server. For simple changes also the waiting list, because the server can write the row itself.
- **Gets harder:** the rows are locked with the password's key, so tasks would need a key of their own. And the server would need the app's rules for parents, archive, repeating tasks and calendars, because no app looks at a change before it counts.
- **A person would notice:** the order of Today no longer differs. But if both change the same thing, the later one wins, and nobody is told.
- **Lines:** about 3,500 instead of 5,520.
- **So** it's no reason to wait. The tools, the choice of access, the sign-in and the checks would stay.

## Not tested

- The real Claude app and a real phone. The steps to try it were played in a browser with a passkey and a client that signs in as Claude does, on the Docker stack, **but without the public address:** this machine can't open one.
- Real texts. The test tasks are short and pack well, so real copies are larger.
- Two versions of the app side by side, and hundreds of waiting changes.

Raw results: `q1-days.csv`, `q1-scenarios.csv`, `q1-fresh.csv`, `q1-speed.csv`. To try it: [`tools/connector-trial/try/README.md`](../../../tools/connector-trial/try/README.md).

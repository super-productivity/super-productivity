# Can the connector do without a second path beside the log?

> Dec 29, 2026 · trial in [`tools/mcp-on-log`](../../../tools/mcp-on-log/README.md), invented accounts only

## Answer

**Yes, if every device is up to date. With an older phone in everyday use, no.** The server is one more device, reads the log, and never gets the password. The app hands it a finished key that opens tasks and nothing else. With up-to-date devices, that key opened no login, no import and no other closed text.

Two things speak against it. **It loses more of what people do:** exactly as much as an ordinary second device, and the copy loses less. **And it isn't smaller:** about 6,200 lines instead of 5,520.

**The way:** in front of every locked text stands its salt, and the key is made from the password and the salt. While an assistant is connected, everything that has only tasks in it gets one common salt on all devices. Everything else keeps the device's own one. Cutting an assistant off means a new common salt.

## The limits

| Limit              | Measured                                                                                                                                                                                                                                                                                                                 |                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| **No app open**    | 24 scenarios in both opening orders and 55 days: no answer lacked an earlier change, and nothing was told differently from what the devices had in the end. On 5 days a task differs between the devices, with an ordinary second device on 6, these 5 among them. **The order of Today** differs on 17 days, there on 3 | met, one remark           |
| **One path**       | Up-to-date devices: one key and one start state when connecting, on all 55 days nothing more. **Older phone: another start state for each run in which the person tracks time**                                                                                                                                          | met / **missed** with one |
| **Private**        | 447 keys on 38,545 texts: of 2,361 closed texts from up-to-date devices, none opened. After cutting off, nothing got the old salt, even from a device that had been away. Not so with an older phone, see below                                                                                                          | met                       |
| **Older versions** | v20.4.0 on the phone, 24 scenarios in both orders, and `master` in one: every device kept syncing, 23 right, the 24th also goes wrong with an ordinary device. Whatever the server can't open, the answer says so                                                                                                        | met                       |
| **Up to date**     | Closed 2 s after a change: 100 of 100 in the browser, 100 of 100 in the desktop app. After 0.6 s 19 of 20, after 0.3 s none, and the answer doesn't say so                                                                                                                                                               | met                       |
| **Full access**    | The 14 tools, up to 100 entries. Not possible as with the copy: linked tasks, reminders, attachments, order, habits, settings                                                                                                                                                                                            | met                       |
| **Fast**           | 95% within 0.65 s with 1,000 + 5,000 tasks, 1.6 s with 10,000 + 20,000, both for 100 changes at once; a single change 0.1 and 0.3 s. First call after a restart: 0.5 and 0.7 s                                                                                                                                           | met                       |
| **Small**          | 50 people: 0.25 cores, 281 MB, sync not slower at the median                                                                                                                                                                                                                                                             | met                       |
| **Safe**           | A fresh attacker got no login and nobody else's tasks. Two faults repaired: anybody could make the server read 64 MB, and one stuck call blocked everybody                                                                                                                                                               | met, one remark           |
| **Simple**         | 4,400 counted here + 750 that stay of the connector with the copy + about 1,100 missing (estimate)                                                                                                                                                                                                                       | **missed**                |

- **"No app open", the remark:** the same tasks are in Today everywhere, only the stored order isn't the same. Each app completes that list at another moment. With the copy it was 9 days. By the referee's rule, order doesn't count.
- **Start states beyond the named ones** come from two things. An older phone puts working hours, a habit or a login behind the same key as its tasks: in three ordinary runs of v20.4.0 and of `master`, 0, 1 and 1 more. **That is a second path again.** And whoever has an own key for Unsplash causes one with each change on that settings page. The app also repairs its data by itself now and then (2 of 24 scenarios, with an ordinary device as well), and that needs one, too.
- **"Safe", the remark:** the server can't know which calendars a plugin fills. By the code, a change from the server goes nowhere by itself, as every such effect only follows changes made on the device. Not played with a real calendar.

## Beside the connector with the copy

| What it costs the person                                                                         | This shape | Ordinary second device | With the copy |
| ------------------------------------------------------------------------------------------------ | ---------- | ---------------------- | ------------- |
| Own offline changes lost, 39 comparisons (the copy: the lead session's count)                    | 18         | 18                     | 10            |
| Morning without a network, 20 scenes: the assistant's change to the day's repeating task is lost | **13**     | 13                     | **1**         |
| Morning with a network, 20 scenes                                                                | 1          | 1                      | 1             |

**Better:** no second list of changes that an app has to carry out, so they are on all devices at once and don't need an open app. The app's own code decides what a change means, not 250 lines that foresee it. Repeating tasks don't end after 14 days. No large copies of the archive.

**Worse for a person:** the table above. The assistant is told once when a device has something else, but the change is gone. All data replaced, or an older phone: the assistant has to wait for an up-to-date app.

**Worse for the maintainer:** the server runs the app, so each server has to be built, tested and released with it. Every new kind of change has to be judged: may an assistant's server open it? What nobody has judged stays closed.

## What our server can open, and when

Only in memory during a call, with a secret that comes in the assistant's token. The copy shows it 17 fields of a task. **Here it's everything in these texts:**

- **Tasks,** open and archived: all fields. Beyond the copy: attachments (a link can have a code in it), reminders, the linked issue's id, number, points and time, and **its last known values**, which can hold text from the issue.
- **Projects, tags, notes, repeating tasks:** all fields, also colours, icons, pictures' addresses, and the export settings.
- **The planner,** the order of lists, and when the archive was tidied up.
- **Settings:** the pages "misc" and "tasks", for example when a day starts, without the Unsplash key and pictures. Also the template for notes.
- **Never:** logins, private calendar addresses, plugins' data, habits, evaluation, boards, sections, working hours, imports.
- **Without any key,** as today: which kind of entry was changed, its id, when and by which device.

**An older phone changes that.** v20.4.0 has one key for everything from one start to the next. An up-to-date app hands it over once it has only seen tasks behind it. **If the person then changes a login, or the phone imports or repairs, the server could open that,** all logins included. Our code doesn't try, and drops the key as soon as an app notices. After cutting off, that key also works until the phone's next start.

**`master` is worse, and it's what most phones will have.** Since `8c375eeb5d` it keeps its key over a restart. Played: logins changed after a restart opened as well. So as it is, **every phone has to be updated before somebody connects an assistant.**

- **The smallest change:** use a new key for writing after each start again, about one line. Then it's like v20.4.0, and other devices wait longer again (#12730).
- **The better one:** ship the two salts with it, about 250 lines. Then this version counts as up to date, long before there is a connector.

## Switching it on

The person allows it in the settings, as with the copy, and gives the assistant the token. The app has to say before: update the other devices first, our server sees the above during a call, and how to cut it off. A new password doesn't cut it off, as the app hands over the new key. Meanwhile an app sends changes after 0.3 seconds instead of 2, and asks for news before. Nobody else notices anything.

## On paper

**Size.** Counted: 1,150 lines in the app (380 of them tests), 2,430 on the server, 820 for tests of lost answers, crashes and races. **Staying** of the connector with the copy, counted: 750 (sign-in, settings, choice of access, end-to-end test). **Missing,** estimated: 1,100 (storage in the database, own process with limits, tests against the database, texts about older versions).

**Our server runs the app's code.** An app release doesn't force a server release: a new field survives, and with an unknown change the answer says that something is missing. But then it says so until the server is updated. A new format version stops the assistant until then. Whoever runs their own server gets this with the server's update, so they have to update both. The program is 11 MB.

**Field sync.** Finished keys would work the same way, and better: each row is locked by itself, also after an import, so no start state would be needed. This connector would save about 500 lines there: start states, saved state, doing a call again (estimate). Rows of a repeating task that both devices make would merge field by field, so most of the 13 lost mornings wouldn't happen, and Today would have one order (by its code, not played). Older versions are locked out there anyway.

## Not tested, and what would change the answer

- The real server, Claude or ChatGPT, real phones, a real calendar, a person travelling between time zones, more than one server process.
- Android's background sync only by reading: it takes any salt.
- An app that is closed between a repair and leaving the start state: then the assistant waits for the next one.
- **"One path" would be met with older phones, too,** if their key could also open working hours, habits and evaluation, just no logins. I left that out, because it shows the server more.
- If offline mornings are rare among people with an assistant, the biggest disadvantage gets small. Nobody knows that number.

**A fault of today's sync met on the way,** not repaired: an hour tracked offline on the day's repeating task can stay on one device (the 24th scenario).

Raw results: `q1-one-path-kinds.csv`, `-scenarios`, `-days`, `-mornings`, `-own-changes`, `-changes`, `-keys`, `-fresh`, `-speed`.

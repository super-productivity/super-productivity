# Question 1: an MCP without the password

> Dec 27, 2026 · by the session P7 · trial in [`tools/mcp-mailbox`](../../../tools/mcp-mailbox/), test accounts only. Numbers are measured unless they say "counted" or "estimate".

## Answer

**Yes. An assistant can read and change nearly everything without our server ever being able to read a task.** The way is a small program on the assistant's side that holds the key. Our server only keeps locked bytes.

- **Changes need an app.** If one is open anywhere, they are done in about half a second, with a very large account in 1 to 2. If not, they wait, and the assistant says so. Reading always works. So "no app has to run" is met for reading only.
- **The price moves to the assistant's side.** On the web and the phone, the AI company holds the file with the key, and the person sets up a skill instead of a connector.
- **A finished product is more than 5,000 lines** (estimate: 6,200 to 8,000, of them 950 to 1,400 on the server).

## Three ways

|                              | **The assistant's own program**                                                    | Our server opens the copy               | The desktop app's own MCP                     |
| ---------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------- |
| We can read                  | Nothing. Only when, how often and how much                                         | During a call. A changed server: always | Nothing                                       |
| The AI company               | What it asks for. On web and phone also the key to the copy                        | What it asks for                        | What it asks for                              |
| Works in                     | Claude web and phone (paid), ChatGPT Work, desktop programs. The web was not tried | Every assistant that takes a connector  | Only on that computer, while the app runs     |
| All devices off              | Reading works, changes wait                                                        | The same                                | Nothing works                                 |
| Steps (counted)              | Claude web and phone 6, Claude Desktop 4, Claude Code or Codex 3                   | 6, as today's connector                 | 4 to 5, exists                                |
| Read 1,000 / find in archive | 0.09 / 0.14 s, large account 0.15 / 0.28 s                                         | 0.01 / 0.03 s, large 0.04 / 0.11 s      | not measured                                  |
| Finished product             | 6,200 to 8,000 lines                                                               | 5,500 to 7,500                          | about 800 to 1,500 more for the missing tools |
| Our server, 50 people        | 0.01 cores, 98 MB                                                                  | 0.06 cores, 169 MB                      | nothing                                       |

Lines are estimates. "Large" is 10,000 open and 20,000 archived tasks, otherwise 1,000 and 5,000.

## How it works

1. The app makes a key for the copy, and a key and a token for each assistant. It writes them into the program, one file of 30 KB without packages, and gives it to the person. The server gets a hash of the token and locked bytes, never a key.
2. The program fetches the copy, opens it and answers. It starts as a command (with a `SKILL.md`) or as an MCP server.
3. A change is one locked request. It contains the ids of new entries and what the assistant saw. The next open app carries out all of them in order with its own local API and services, and leaves a new copy.
4. **What was changed since stays.** The assistant is told what was not done.

**In the copy:** all tasks with notes, days, time and estimates, projects, tags, project notes, repeating tasks, the whole archive, the time zone. **Not in it:** logins, settings, attachments, issue links, habits, boards. Leaving out notes or the archive is possible, but not built.

**Cutting one off:** the app changes the copy's key and locks it again for the others, who notice nothing. Tried with two assistants. Whoever kept an old copy can still read that one.

## The limits

| Limit       | Result                                                                                                                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full access | **Partly.** 14 tools as before, but changes need an app. Missing: order of lists, moving a subtask, more of a project than its title, reminders, attachments, boards                                                          |
| Fast        | **Yes at an everyday pace, with two exceptions.** See the next table. Over the limit: 100 tasks at once (1.1 s, slowest 2.1; large 3.1 and 5.3), and a change within 2 seconds of news on every open app (1.9 s, slowest 2.1) |
| Small       | **Yes.** See above. Sync was not measurably slower                                                                                                                                                                            |
| Right       | **Yes,** see below                                                                                                                                                                                                            |
| Simple      | **No,** if 5,000 lines cover the whole product. The trial has 2,900 without tests. An app release forces no server release                                                                                                    |
| Private     | **Yes,** and more than asked: not even the tasks                                                                                                                                                                              |

**How long a change takes,** as 95% of 11 calls each, about 2 seconds apart:

|                                                  | 1,000 + 5,000, one app | Two apps | 10,000 + 20,000, one app | Two apps |
| ------------------------------------------------ | ---------------------- | -------- | ------------------------ | -------- |
| Add one                                          | 0.45 s                 | 0.63 s   | 1.2 s                    | 1.4 s    |
| Change 20                                        | 0.50 s                 | 0.55 s   | 1.6 s                    | 1.7 s    |
| Add one right after the person changed something | 0.47 s                 | 0.53 s   | 1.6 s                    | 2.1 s    |

**Corrected on Dec 27:** I had only measured with one open app. The referee found about 2 seconds with two. **The 2 seconds are the app's own pause after it has taken in changes from elsewhere.** I tried it without: if the assistant then plans a subtask whose parent is already in Today, both stay in the list, because the app skips tidying it during the pause and doesn't catch up. So the pause stays. Now an app with news rests before it takes the work, and one that is up to date goes first. With 1.5 seconds between the calls, that made it 0.6 s instead of 2.2 s at the median. If every open app has just had news, nothing is gained.

**The first read after a change** took the referee 2.1 s, once on each of three days, right after all apps had been reopened. I replayed that order six times and always got about 0.1 s, so it is **not explained**. The length fits the server waiting in steps of a second for a copy that doesn't come. While looking for it I found and fixed two faults in the server:

- If an app had been open and quiet for more than 4 seconds, a read right after a change didn't wait for the new copy. It showed the old one, with the note that something newer exists. Now it takes 0.1 s and is up to date.
- If the app was closed right after a change, a read waited 4.1 s in vain. Now it is 2.1 s, then comes the old copy with that note.

**The 24 scenarios,** each command in a new process: no clash that an ordinary second device doesn't have. With only the phone, whose requests waited, the devices agreed in everything except when a task was done. With an ordinary device in the assistant's place, 7 of 24 also differed in the order of lists or in the planner. What the assistant saw was right in all 48 plays. I ran all of it again over the finished code, with the same result. The tests count every difference, so they are red for these known ones, too.

**Also right:** all devices off for a day and then two at once; requests that build on each other; 100 at once; the app closed at three moments of the work; a killed program and the same call again. **Beside v20.4.0 alone,** requests wait, and the assistant hears that older versions don't carry them out and that something newer exists.

**With an assistant:** two fresh agents got only the folder and ten everyday requests. One had 10 right with 24 commands, a smaller one 9 with 22 (it logged the time of a call and asked before finishing the task). With all devices off, the smaller one said plainly that nothing had happened yet. The MCP form was not tried with an assistant.

## What we, or a changed server, could do

|                     | Stored | During a call | With changed code                                                                          |
| ------------------- | ------ | ------------- | ------------------------------------------------------------------------------------------ |
| Password, account   | No     | No            | No ¹                                                                                       |
| The copy, a request | Locked | Locked        | Locked. It sees times, sizes and how many                                                  |
| Change something    | –      | –             | It can't invent a request. It can hold things back, or show an old copy with its true date |

¹ Except by changing the app that we deliver, above all the web version. That is so today, too.

- **A request sent twice** is done once, also on another device and after a restart. **One gap:** if the server gives the same time entry to two devices at the same moment, it counts twice.
- **It can undo a cut-off** for a device that never saw it, because today's sync believes the server which change is newer. Devices that saw it then leave no copy.
- **Our server opening the copy** would be much weaker: it gets the key once in the open, could keep it, read everything and write requests. The app could not tell these from real ones. The smallest brake: ask the person before more than a few deletions. That also helps if somebody steals the file.

## What it doesn't solve

- **A device that was offline** loses its older change to the assistant's newer one, or a task it changed is deleted. An ordinary second device does the same today.
- **Many calls in a row** can reach the limit of 100 uploads a minute. Then they wait.
- **Uploading:** 51 KB per copy, 550 KB for the large account, at most once a minute after changes. With 50 a day that is 2.5 or 27 MB (estimate), so on a phone rather less often.
- **If an app is killed** after it took requests, another app waits up to two minutes before it takes them over. The same app goes on at once.
- **A repeating task** can't be renamed, and not be changed before an app has made it. A task that two devices created for the same request can keep two creation times.

## On the person's own computer

- **The desktop app** can start with the computer and stay in the tray today. Empty it takes 365 MB, with 1,000 + 5,000 tasks 470 MB. It answers 0.9 s after its start. Asked from elsewhere through the mailbox while minimized, it did a change in 0.4 s (slowest 0.7).
- **The first trial as a small program** takes 160 to 180 MB and answers after 0.5 to 0.6 s, but the first time ever after 7 to 11 s. It would make changes without any app. But it needs the password and a computer that is on, and there the desktop app can run just as well. In a skill, the password would open the whole account. **I would leave it out.**

## Setting it up (counted from the docs, not tried)

- **Claude web and phone, 6:** settings in the app; make the assistant and save the file; in Claude allow code; allow our address; upload the skill; switch it on. The phone then has it too. Not on the Free plan.
- **ChatGPT Work:** probably one or two more, since the skill has to be in a plugin.
- **Claude Desktop, 4:** settings; save; open the file; install. **Claude Code or Codex, 3:** settings; save; paste one command.

## Lines for a product (estimate, with tests)

| Part                                         | Lines          | There already                        |
| -------------------------------------------- | -------------- | ------------------------------------ |
| Program and skill                            | 2,300 to 2,700 | trial 1,270                          |
| App: copy, carrying out, settings, the files | 2,700 to 3,500 | trial 1,180, local API               |
| Server: storage, limits, cleaning up         | 950 to 1,400   | trial 470, tokens of today's mailbox |
| Wiki, privacy text                           | 250 to 400     |                                      |

**Which sync is chosen hardly matters.** About 60 of 2,900 lines touch it: sync now, is all sent, the place in the log, one synced entry.

## How it was measured, and what is missing

Real browsers, the real desktop app, sync server and Postgres on one machine with 4 cores. Without the internet's delay: each command is one request or three. A planted fault (the app forgets what was done) turned the check red: one hour became three. Two attacks by agents that only had the code found 22 faults. The fixes were played again with the attackers' own scripts; what is open is listed above.

**Not tested:** the desktop app with the large account (signing in took longer than my test allows), Claude or ChatGPT on the web, real phones, a month of use, accounts with several people's assistants at once, an update of the app while the file stays old.

**What would change the answer:** if Claude's web workspace can't reach our address or drops the file. That is the first thing to try, by hand, in ten minutes. And if a connector is a must for ordinary people: then only the weaker middle column is left.

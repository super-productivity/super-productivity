# What did sync throw away on my own devices?

[`own-device-check.js`](own-device-check.js) reads the app's own database on this device and shows the changes that sync gave up. It changes nothing, sends nothing and keeps nothing. It doesn't bring anything back either.

## How to run it

Do this on **every computer that you use**, best on the same day. Each device knows things that the others don't.

1. **Open the console.** In the desktop app press `F12`, on a Mac also `Cmd+Alt+I`. In the browser open app.super-productivity.com and press `F12`, on a Mac `Cmd+Alt+J`. Then choose the tab "Console".
2. **Open the file, copy all of it, paste it into the console** and press Enter. If the console refuses, type `allow pasting`, press Enter, and paste again.
3. **Read the table.** Copy the line above it into the chat with the lead session, and press "Close". The line has numbers and words like "Name" or "Time", but no titles and none of your text. The table does show your titles, so don't post a picture of it. If "things not judged" in the line is above 0, a row may be missing.

## How to read it

Each row is one clash: two devices changed the same thing, and neither knew of the other's change. Clashes that cost nothing have no row. The line counts them as "left out".

| Column                     | What it says                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| This device, The other one | What each of them did, and when. "+45 min" was added to the time, "20 min" replaced it. If one had nothing to do with what got lost, it shows what else it did    |
| Kept                       | What is there now                                                                                                                                                 |
| Thrown away, **red**       | What is gone. **Ask yourself for each row: would I have wanted that?** Of two names for one task, only one can stay. A lost link or 45 lost minutes are different |
| "Missing on the others"    | It is still here, but the other devices never got it                                                                                                              |
| Thrown away, **grey**      | "Can't tell here": the other device settled this one, so look at its table                                                                                        |

**Left out:** both sides had the same value, both changes were kept, the same copy of a repeating task, the order of a list, what the app plans by itself, and what you changed again later.

## What it can't see

- **Much more than 7 days.** The app deletes older changes. On a new device it's less.
- **What another device gave up before sending it.** Only that device's own table shows it.
- **What you gave up with "use the server's data".** The app then starts its records afresh. The line gives the date of the last time.
- **Whether you changed something later on purpose,** if another device settled the clash. That's why such rows are grey.
- **Folders that were there before the first day, and rare changes** such as rounded times, sections or archived projects. They count as "both kept" or are grey.
- **Two glasses of water, one counted on each device:** the one that didn't settle it shows a grey row, although nothing is lost.
- **What it can't read.** An old or broken entry is skipped and doesn't stop the table. The line counts them: "changes not read" and "things not judged".
- **Phones.** Their apps have no console. They appear only as "the other one".

## Test results (2026-12-28)

- **66 scenes with two devices,** in the running app with a real SuperSync server and encryption, on v20.4.0 and on `master` (`f75370e087`). What counts as lost comes from the referee's notes and from 33 scenes of my own.
  - Scenes that lose something: 42 on `master`, 44 on v20.4.0. **All have a row** on at least one device.
  - Scenes that lose nothing: 17 and 16. **None has a red row.** One has a grey one, the glasses of water on `master`.
  - The others are open to argument or lose nothing that a row could show. In one, a setting goes with "use the server's data": no row, but the line has the date.
  - Most scenes were played before the last changes, which touched the wording, the layout and how broken entries are skipped. The final file ran on recordings of 62 scenes from `master` and 56 from v20.4.0 with the same result, and in the running app on two scenes of each.
- **The database** was the same before and after on all 264 devices. The script sent no request.
- **50,000 changes** (made up, 7 days): 2.4 and 3.7 seconds. The app stood still for 0.3 seconds at most, and a task added meanwhile was saved.
- **Broken entries:** I mixed 24 of them into each of the 236 recorded devices, such as changes without a payload, a clock or an id, and unknown codes, plus a state and an archive that look different. The rows were the same as without them. The version before stopped at once.
- **WebDAV:** the lead session played it in the released web app (v20.4.0), plain and encrypted, then with 14 kinds of broken entries on both devices. The rows were right and stayed the same, and the script sent no request.
- **Four planted mistakes** in the script: the check noticed each of them.
- **Developer tools:** in the released v20.4.0 for Linux, `F12` opens them, and the script ran there on an empty profile. For Windows and macOS I only read the released code, which sets the same keys. If a key does nothing, start the app with `--dev-tools`.
- **A fresh reader** with only this page ran it in a test profile and explained 3 of 5 rows. In the other two it couldn't see one side's change or what was kept. It also stumbled over "put away", "all data replaced", an empty "–", and "Last change". The table and this page say these things more clearly now, but nobody has read them afresh since. It pasted by program, so nobody has tried `allow pasting`.

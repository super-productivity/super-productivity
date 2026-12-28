# What did sync throw away on my own devices?

[`own-device-check.js`](own-device-check.js) reads the app's own database on this device and shows every change that sync gave up. It changes nothing, sends nothing and keeps nothing.

## How to run it

Do this on **every device that you use**, best on the same day. Each device knows things that the others don't.

1. **Open the console.** Desktop app (Linux, Windows): press `F12`. On a Mac: `Cmd+Alt+I`. In the browser: open app.super-productivity.com and press `F12`, on a Mac `Cmd+Alt+J`. Then choose the tab "Console".
2. **Paste the whole file** and press Enter. If the console refuses, it says so: type `allow pasting`, press Enter, and paste again.
3. **Read the table,** copy the line above it into the chat, and press "Close". The line has only numbers and kinds, no titles and no text. The table does show your titles, so don't post a picture of it.

## How to read the table

One row is one clash: two devices changed the same thing, and neither knew of the other's change.

| Column                       | What it says                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| This device, The other one   | What each of them had changed, and when. "+45 min" was tracked, "20 min" was typed. Only what the loss is about, not every change           |
| Kept                         | What is there now                                                                                                                           |
| Thrown away, **red**         | What is gone. **The question for each row: would I have wanted that?** Two names for one task: only one can stay. A link that is gone: maybe not |
| Thrown away, **grey**        | "Can't tell here". The other device settled this one. Its own table has the answer                                                          |
| "Missing on the others"      | It is still here, but no other device ever got it                                                                                           |

**Left out,** and counted in the line: both sides had the same value, both changes were kept, the same copy of a repeating task, the order of a list, what the app plans by itself, and what a person changed again later.

## What it can't see

- **More than about 7 days.** Older changes are deleted, some earlier if the storage is full.
- **What the other device gave up before sending it.** Only that device's table shows it.
- **What went when all data was replaced,** for example after "use the server's data". The app starts its records afresh then. The line only gives the date.
- **Whether the other person knew.** If the other device settled a clash, its new value can also be an ordinary later change. Then the row is grey.
- **A folder or an order that was there before the first day,** and rare changes (rounded times, sections, archived projects). These are grey or count as "both kept".
- **Phones.** There is no console in the apps for Android and iOS. Their side shows up only as "the other one".

## Test results

(being filled in)

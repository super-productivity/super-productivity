# Moving people to field sync (P18)

**People would move by updating the app, and SuperSync does the rest by itself.** Nobody is asked anything, and nothing was lost in the last round. For us it's one app release, one server update and a few server settings. **One line is clearly missed: the move takes 1,247 lines instead of 800.** SuperSync can go first and doesn't wait for files.

How sure? Good for what was played: invented accounts, browsers, my own server. Real phones, Dropbox and OneDrive are untested. My last three rounds each still found a way to lose something. All are repaired, but more are likely. I'd start with a handful of accounts.

**Where it stands (30 December):** nobody moves yet, because field sync missed a line in its third attack. This branch doesn't have the engine's last repairs (`90ee1be6c7` and later). After that merge, the main moves, the way back, the closing steps, `takeRemote`, "somebody else replaced all data" and the first upload of a large account have to be played again. Everything in this report was played without them.

## What a person sees

- **SuperSync:** update the app. Once all devices of the last 45 days can do it, the account moves with the next sync. The app starts again once, not while somebody types, and time tracking goes on.
- **One device nobody updated:** the account waits for it, until a last day that you set. Then it moves all the same, and the old app says "Your app version is too old… Please update!". It keeps what it couldn't send, and after the update everything arrives.
- **Dropbox, WebDAV, folder:** nothing changes for now. Step two is ready but not offered: one button on the first device, one tap on each other one.
- **iPhone:** the same, but not tried.
- **Whoever changes from SuperSync to WebDAV** gets today's sync there by itself, with all data. On the way back comes today's question which side to keep.
- **Accounts without a password** move like any other once they have one. Until then they send nothing, but that's so today: the app has refused since v18.13.0, and the server since August. After "Set Password", each other device asks for the password and then which side to keep. No special step is needed before the last day.

## The lines

| Line                | Result                                            |                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Nothing is lost** | **Met**                                           | From v20.4.0, v19.1.0 and v18.14.0: 3 moves over SuperSync, 6 over WebDAV, with and without a password. Two devices had never-sent changes, the third came "weeks" later. App closed at 27 steps, two devices at the same moment 6 times. The shared accounts as well, the largest with 10,015 open and 20,008 archived tasks. Every difference has a known, harmless reason |
| **Few questions**   | **Met**                                           | SuperSync none. Files: one button, then one tap per device                                                                                                                                                                                                                                                                                                                   |
| **Old files stay**  | **Met**                                           | An old version went on with them, and the new one warned the next day, in 6 of 6                                                                                                                                                                                                                                                                                             |
| **A way back**      | **Met**                                           | Three devices there and back, one with unsent changes: nothing missing. v20.4.0 has the same afterwards. The 30 days weren't waited for                                                                                                                                                                                                                                      |
| **Small**           | **Missed**                                        | 1,247 lines. About 250 are for files, 180 for the way back (by file). The normal build stays as it is                                                                                                                                                                                                                                                                        |
| **Starts as fast**  | **Met after the move, narrowly missed before it** | Median of 20 starts with 1,000 open and 5,000 archived tasks: today 975 ms, both engines before a move 962, after it 889. In seven of nine runs, both engines before the move took longer, by 30 to 160 ms                                                                                                                                                                   |

**Why not simpler?** I played that: the app sees two filled accounts and asks which one to keep, on two of three devices, and never-sent changes are gone. A hard cut has the same problem, for everybody on one day.

## What you do, in order

1. **Server first,** with the new tables and `FIELD_SYNC_ENABLED=true`. Nobody moves yet. Whoever runs an own server does nothing: without the new endpoints, the app stays on today's sync and doesn't ask.
2. **Release the app** with both engines. Before that, take out the trial's guard against the production server.
3. **Start small:** `FIELD_SYNC_MOVE_ACCOUNTS=12,57`, then `since:2027-02-01` for new accounts, `10%`, `100%`. Look at how many have moved, which versions are in use, and what people write.
4. **Set the last day** and announce it: `FIELD_SYNC_MOVE_ALL=true`.
5. **30 days later,** the way back can go, and later today's sync on the server.

**To stop halfway,** empty `FIELD_SYNC_MOVE_ACCOUNTS`. Who has moved stays there and goes on syncing. One SQL line sends accounts back with everything done meanwhile. A folder has no button for that yet, only a console command. **Don't bring back an older server version once somebody has moved.** The app then shows an error at each sync. It loses nothing itself, but what old devices send meanwhile could be missed (only read in the code).

## How long both engines stay, and what that costs

As long as files use today's sync, or anybody may come back with unsent changes.

**Of 1,588 commits on `master` in three months, 11 would have needed something in field sync,** and 7 of these work in both engines. Nine were a line in a table (such as `isWontDo`), two real code (such as adding up habit counts). Three more, such as "Recently deleted", needed code outside the data. No new kind of data came up. The larger part is elsewhere: 89 commits repaired only today's sync, and that goes on as long as it lives. This was counted by reading.

**After today's engine is gone,** a late device still has its old log. I'd be strict: it takes the account and loses only what it never sent. If the last versions with both engines save the whole state at every start, a later app can offer it as a backup: a few dozen lines instead of 3,900 (estimate). Asking for a backup file isn't enough, because the update comes by itself. Data from version 16 moved without a loss, but only while today's engine is there.

**What gets easier without…** the deprecated folder: hardly anything, it shares its code with WebDAV. All files: about 250 lines, and today's sync could go completely. The way back: about 180 lines, but I'd keep it for the first month.

## What I found, and what stays open

All repaired:

- **A fault in the shared engine:** with a large archive, a device could end up with an empty one. 2 of 3 devices lacked all 20,008 archived tasks, though the server had them. The lead session played what could follow without the repair: "Compress the archive" on such a device deletes the tasks everywhere. To see it, take the change in `_rest()` out and move the shared account `large`.
- **Back to an older version for a while:** who installed the version before again, worked with it and then updated, lost all of that (found by the lead session). Now it comes along, also twice in a row, and nothing is done twice.
- **A backup restored just before the move** lost its old work sessions. Two devices that move at once after restored backups lose nothing unasked, 8 of 8.
- **Six more ways** that a fresh attacker found, most around the way back and lost answers.

**Open:**

- If the new rows don't say the same as the app, an account stays on today's sync. The app says so once, with a button to report it. No account that I know does that. Look at such reports before the last day.
- After a way back, a device that stayed on the old version all the time and has unsent changes gets today's question which side to keep (played by the lead session).
- With the largest account, the other devices need 10 seconds at the first start after the move, once.
- Android's reminders in the background only read the old log.
- Two devices that go back within the same seconds, and "change password" on a device that hasn't moved yet, weren't played.
- A new install still starts with today's engine and then moves. "Weeks" were a changed date on the server.
- Five texts are only in English: four for files, and the one above.

## How to repeat it

Commands, settings and queries are in [the tools' README](../../../tools/field-sync/README.md). Released versions run beside the new one, against a server and a WebDAV folder on one computer. A planted fault turned each kind of check red, except for files and the single scenes, which have none. **Files need the production build:** a development build uses another folder, so old and new versions never meet, and everything looks fine.

Raw results: `field-sync-move-*.csv` beside this page. `final` is the round on the app of `cb3a4362`, before any later engine repair. `after the last change` repeats what that change touches. The attack scenes, the shared accounts `old` and `everything`, and the planted faults ran just before the engine's repair.

**Changed in the shared engine:** about 240 lines, most in `field-sync-engine.service.ts`, the rest in `kernel.ts`, `field-sync-rows.ts`, `field-sync-transport.ts`, `field-sync-op-log-store.service.ts`, `field-sync.db.ts` and `archive-of-actions.ts`. They do old changes again at their own time, and prepare the way back.

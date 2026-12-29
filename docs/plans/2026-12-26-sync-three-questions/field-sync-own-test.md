# Field sync on the maintainer's own devices: is it ready?

_2026-12-29, for commit 90ee1be6c7. How to set it up: [the guide](../../../tools/field-sync/OWN-TEST.md). Raw output: [field-sync-own-test-raw](field-sync-own-test-raw)._

**All six points are met on a computer and in the browser.** On a phone, nobody has seen the app work. And a third reader still has to attack this commit: please wait for that before you put your data in.

| What         | Ready? | What was seen                                                                                                                                                                                                                                                            |
| ------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Up to date   | Yes    | `master` of 29 December is in it. 1 of the 67 days is wrong, the same one as before: a parent's estimate shows an old sum                                                                                                                                                |
| Known faults | Yes    | The four, the time lost on closing, and what the other sessions found until this evening: 43 scenes in the running app, most of them seen wrong first. Some lost data, such as an archive that was deleted on every device                                               |
| The data     | Yes    | Three invented accounts went backup, app, server, second device, backup, v20.4.0: with everything, with old shapes, and with 10,000 open and 20,000 archived tasks. What differs is listed below                                                                         |
| Apart        | Yes    | Played on Linux beside v20.4.0: nothing written outside its own folder, the normal app's data unchanged, nothing sent to the official server, and no login to a stand-in for yours. Your real server was not touched or tried                                            |
| The diary    | Yes    | No false alarm on 67 days, and none on three times 30 days with devices offline for days (played before the last repairs). An engine broken on purpose was found on 3 of 3 days, and 425 of 444 single damages. The other 19 were a day or a done mark on archived tasks |
| The guide    | Yes    | A fresh helper got the server, desktop, web and the Android build going with only that page. What tripped it is corrected. "Beside a real server" was played before that, with a stand-in                                                                                |

## Before you put your data in

- **Keep the backup from the normal app.** With your unchanged account, it's the way back.
- **Starting right after a change is slower with many tasks:** 1.4 s instead of 0.8 s with 10,000 open tasks, if the app was closed within seconds of the change. Otherwise it's faster (0.5 s instead of 0.7 s), and with 1,000 tasks it's the same. "Slower to start" is one of your reasons to stop, so decide beforehand whether this counts.
- **The first upload is slower, and there is more data:** 12 s instead of 4 s, and 25 MB on the device instead of 3 MB (10,000 open, 20,000 archived). After that, 150 changes take 0.1 s instead of 1.2 s.
- **Different after moving, and harmless:** the order of a task's tags, the time of the last change, planned days in the past, two fields of old versions, the settings for sync. A parent's own time is shown on its first subtask.
- **The test app is quiet:** no reminders, issue providers or calendars until you tick a box, or a comment would arrive twice.
- **Android: keep the signing key.** Without it, an update means deleting the app and its data.

## Not tested

- **A real phone.** The Android app builds and could be installed beside the normal one in an emulator, but there the web view crashed in both. The iPhone web app was only used in Safari's engine on Linux.
- **Windows and Mac**, and real issue providers with the box ticked.
- **Real time.** The 30 days were played in minutes.
- **What the diary doesn't compare:** the order of lists, the start and end of work, a parent's estimate.

## Open

- **Two red random days** out of 677 that nobody has looked into: a deleted task is back, and a section shows one task less after a restart. The harmless known ones are [listed with the rules](../2026-12-26-field-sync-trial-results.md#rules-that-had-to-be-added).
- **Repairs brought new faults** twice today. The random days caught one, the test session the other. Both are repaired.

## What came on top

- **Rules: 33 instead of 28**, [each with what it costs](../2026-12-26-field-sync-trial-results.md#rules-that-had-to-be-added).
- **Lines:** 500 more in the engine (649 new, 153 gone), 1,066 for the test app with its diary, 96 at hooks in the app and the server, 3,489 for tools, 1,386 for tests.
- **Shared with the sync over files:** all of the engine, `src/app/field-sync/` without `own-test/`. The local database has version 2, and the server checks one more condition when an account is replaced.
- **The normal build** has none of the test app in it. Two marks at automatic changes of repeating tasks do nothing there.

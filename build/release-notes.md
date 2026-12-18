For all current downloads, package links, and platform-specific notes: [see the docs](https://super-productivity.com/docs/how-to/downloads-and-install/).

## Highlights

- New **Task Dependencies & Gantt** plugin (#12239)
- **iOS home screen widget**, ported from Android (#12212)
- Paste images as attachments when creating tasks (#11546)
- Group tasks by priority in the view customizer (#11008, #12204)
- New devices sync a long history faster the first time (#12098)
- Desktop: new setting to start on system startup (#5572, #10780)

### Tasks

- Set priority inline in the task context menu (#12289) or from the add task bar (#12278)
- Turn tags on and off with chips in the task context menu (#12294); the menu's quick rows are now aligned (#12298)
- Task detail shows empty links and tags as chips (#12288)
- Copy a task link and open tasks through a protocol link (#9941, #11887)
- Repeating tasks: after you change the tags or time of one occurrence, the app offers to apply the change to the whole series (#12274)
- Starting the timer now prefers tasks already in progress (#11826)

### Schedule & UI

- Refreshed schedule: filled event blocks, a calmer header and view toggle, fewer icons, and the time badge no longer covers event titles (#12287, #12302, #12303, #12305)
- Mobile: the bottom-bar icons have labels (#12286), and the nav drawer no longer has a close button (#12279)
- Tap the status numbers on a phone to see what they mean
- Shorter side nav rows for mouse users (#12284)
- Settings tabs always show labels and fit at every width
- Clearer empty states for Inbox, Worklog and Metrics (#12273, #12277)

### Integrations & Plugins

- Jira: the task deadline syncs to the Jira due date (#10197); story points are read from select and text fields (#12115)
- Nicknames for iCal calendars (#11517)
- Plugins can add blocks to task details (#11894); the plugin lists show as compact rows (#10942)
- New community plugins: Liquid Glass UI (#11812), Dynamic Time Board (#11152), Joplin Notes Sync (#11716)
- Local REST API: set task priority (#11922) and place tasks in a project's backlog (#12168)
- MCP: get, set and stop time tracking (#11860); `create_task` can file a task into a named project (#11280)
- Plainspace: manage shared tasks from the project context menu (#12108), see team ownership and claim tasks (#12100)

### Fixes

**Sync**

- "Done" and "add to Today" are no longer lost when combined with time tracking, a rename or a reminder (#12222, #12281)
- CORS and TLS sync failures show their real cause (#12272)
- The storage-full notice offers to free up space (#12178)
- Sync now asks before skipping a repair over missing data (#12249); a repaired archive is saved (#12198); plus more sync robustness fixes (#12192)
- Sync.md: a task whose row can't be parsed is no longer dropped (#12199)

**Reminders & repeating tasks**

- "Done" in a notification works for overdue and not-yet-created repeat instances (#12224, #12275)
- The next alarm is set for repeats that wait for completion (#12229)
- Reminders for future scheduled tasks lead with Dismiss (#12154, #12169)
- Across a daylight-saving change, only the real repeat instance shows (#12166)
- CalDAV: recurring VTODO series are never completed or deleted (#12240); backslashes in event text are kept (#12114)

**Android & iOS**

- Fixed a splash-screen crash on Android 12–13, a crash from saved WebView state (#12225) and a background service issue (#12271)
- iOS builds made with Xcode 27 launch correctly (#12301)

**Tasks & planning**

- The custom day start applies to timed deadlines (#12095), and the deadline calendar opens on that day (#12016)
- Planner fixes: week range (#12270), placement of timed tasks (#11522, #12266), the date and time shortcut (#12188)
- Booked end times are kept while tracking time (#11862, #11865)
- Tag fixes for #words in titles (#12129, #12217); pasted subtasks get their total time (#12226); a typed subtask draft is added (#12146)
- You can drop tasks into collapsed sections (#11085); a searched task stays on screen in sorted lists (#11482, #12276)
- The bulk tag menu works in touch selection mode (#11957); Escape keeps the task selection (#12101)
- Focus mode shows remaining time in the task widget and tray (#11966)
- Global shortcuts register reliably at startup (#12227); disabled issue providers stop polling (#11953)
- The Jira issue panel no longer freezes on crafted links (#12119)

**Privacy & security**

- Anonymized exports mask leftover Jira, image and wallpaper keys (#12116); exported logs leave out the sync folder (#12121); plugin HTTP errors leave out request URLs (#12118)
- Updated `ws` for GHSA-37g9-w4hg-h9qr (#12228); SuperSync passkey links use a match code (#9032, #11612)

### Performance

- No more per-second recalculation and re-rendering while tracking time (#12269)
- Desktop: lighter backups (#12265) and a capped tray menu (#11106)

# Market scorecard

**Snapshot 2026-11** · SP v19.3.1, plus unreleased changes on `master` up to
`0df0375` (2026-11-01) · target, competitor set and method: [README.md](README.md)

How this snapshot was gathered:

- **SP facts** come from the 2026-10 reading of the code, re-checked in 2026-11
  against the 217 commits since `43269ba` and the issues and PRs linked in the gap
  list. Dimensions those commits do not touch carry forward. Later changes on
  `master` are listed under [Unreleased on master](#unreleased-on-master).
- **Competitor facts:** in 2026-11 most vendor pages, changelogs and pricing pages
  were fetched and are marked **read** on the Sources lines. Fetches summarise the
  page, so quotes are paraphrased. Facts from search excerpts stay **snippet**.
  Blocked or empty in 2026-11: reddit.com, alternativeto.net (403), the Google Play
  listings (truncated), appbrain.com (403), several App Store ids (404) and the
  help-center changelog of TickTick (truncated). GitHub was reachable.
- Each **Sources** line gives the month checked; prices and ratings are as of
  that month. Check store ratings and prices directly before quoting them.
- **OpenTodo** was added on 2026-12-11, between refreshes. Its facts were read
  from its repository at `c41d493` (v1.18.0) and its website's source, and it is
  scored against SP v20.3.2, the latest release then. The rest of this snapshot
  stays on v19.3.1 until the next refresh.

## Summary

- **Must be best:** SP is better than all three general todo apps on every
  must-be-best dimension except focus, where it ties with TickTick. Against the
  specialists it is better on privacy and price, and on developer integrations
  against the five scored on it. Three must-be-best dimensions are not met yet:
  - **Time tracking:** Toggl Track and Clockify are better on time entries and
    editing them.
  - **Daily planning:** Sunsama and Akiflow add weekly rituals and two-way
    Outlook sync. SP's own "Finish the week" is on `master`, unreleased.
  - **Focus:** a tie with TickTick.
- **Must not lose badly:** this is where the distance to "best on the market"
  is. SP loses to TickTick and Todoist on all eight of these dimensions.
- **To Do List:** SP wins on capability. It loses on the phone: first run, capture
  and polish.
- **OpenTodo** (added 2026-12): it competes on SP's own loop and imports SP
  backups. SP is better by far on developer integrations, and better on time
  tracking tied to tasks and on the desktop. OpenTodo is better on capture,
  organization, calendar, reminders and time entries, and far easier to
  self-host. [Its section](#privacy-first-opentodo) has the reasons.

| Competitor | Better for the typical user?  | SP better by far                                                     | SP worse where it must not lose badly                |
| ---------- | ----------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| TickTick   | TickTick                      | Time tracking, developer integrations, privacy                       | All eight dimensions                                 |
| Todoist    | Todoist                       | Time tracking, focus, privacy                                        | All eight; capture and mobile polish by far          |
| To Do List | To Do List, for a casual list | Organization, planning, time tracking, focus, developer integrations | Capture on phones, mobile polish, first run (by far) |

## General todo apps

Verdicts are from SP's side; "Must not lose" means must not lose badly. Each
app's section below gives the reasons.

| #   | Dimension                        | Group         | TickTick       | Todoist        | To Do List      |
| --- | -------------------------------- | ------------- | -------------- | -------------- | --------------- |
| 1   | Quick capture                    | Must not lose | Worse          | Worse, by far  | Worse on phones |
| 2   | Organization                     | Must not lose | Worse          | Worse          | Better, by far  |
| 3   | Recurrence                       | Tracked       | Tie            | Slightly worse | Better          |
| 4   | Calendar                         | Must not lose | Worse          | Worse          | Better          |
| 5   | Daily planning and time-blocking | Must be best  | Better         | Better         | Better, by far  |
| 6   | Reminders                        | Must not lose | Worse          | Worse          | Tie             |
| 7   | Time tracking                    | Must be best  | Better, by far | Better, by far | Better, by far  |
| 8   | Focus and breaks                 | Must be best  | Tie            | Better, by far | Better, by far  |
| 9   | Views                            | Tracked       | Slightly worse | Better         | Better          |
| 10  | Habits                           | Won't compete | Worse          | —              | —               |
| 11  | Notes                            | Tracked       | Worse          | Tie            | Better          |
| 12  | Collaboration                    | Won't compete | Worse          | Worse, by far  | Tie             |
| 13  | Developer integrations           | Must be best  | Better, by far | Better         | Better, by far  |
| 14  | Consumer integrations            | Tracked       | Worse          | Worse          | Tie             |
| 15  | Extensibility                    | Tracked       | Better         | Tie            | Better          |
| 16  | Platforms and widgets            | Must not lose | Worse          | Worse          | Better          |
| 17  | Mobile polish                    | Must not lose | Worse          | Worse, by far  | Worse           |
| 18  | Sync reliability                 | Must not lose | Worse          | Worse          | Mixed           |
| 19  | Offline, privacy, ownership      | Must be best  | Better, by far | Better, by far | Better          |
| 20  | Price                            | Must be best  | Better         | Better         | Better          |
| 21  | AI                               | Open decision | Worse          | Worse          | Tie             |
| 22  | Customization                    | Tracked       | Better         | Better         | Better          |
| 23  | First run                        | Must not lose | Worse          | Worse          | Worse, by far   |

### SP baseline (v19.3.1)

1. **Capture**
   - The add-task bar parses `+project`, `#tag`, `@date`, `30m` estimates,
     recurrence such as `@every friday` and priority `p1`–`p3` (#10974). `@` dates
     follow the UI language and date order (#10970). `!deadline` exists but is off
     by default (`src/app/features/tasks/short-syntax.ts`).
   - The local REST API applies this syntax unless a request sets
     `isIgnoreShortSyntax`. The Android share sheet, MCP (#10251), SuperSync AI
     capture (#10759), iOS share, the URL scheme and `.eml` drops store titles
     literally.
   - Android launcher shortcuts for New task, Today and Inbox (#10971).
   - No voice capture.
2. **Organization:** projects, Inbox, tags, sections, project folders, priorities.
   - Subtasks go one level deep (`task.component.ts`: `parentId || id`).
   - One filter, sort and grouping per view, stored on the device only. No saved
     filters.
3. **Recurrence:**
   - Daily, weekly, monthly or yearly every N days, weeks, months or years.
   - Monthly by nth weekday or last day.
   - Repeat from the completion date, skip overdue, pause, subtask templates.
   - Optional repeat end date (#10276). Missing: an end count, hourly, yearly by
     nth weekday.
4. **Calendar:**
   - The schedule has day, week and month views.
   - iCal subscriptions, Outlook's included, are read-only.
   - The bundled Google Calendar and CalDAV Events plugins read, create, update
     and delete events, and can auto time-block tasks.
   - The CalDAV tasks (VTODO) provider syncs done, title and notes, and can create
     and delete VTODOs when you opt in (#10991, #10989).
   - Deadlines show in the schedule (#10310); the planner colours each calendar
     (#10965).
5. **Planning:**
   - A planner that opens with 15 days on desktop (5 on phones), loads more on
     scroll, and shows each day's capacity against work hours.
   - The schedule fits tasks around fixed blocks.
   - "Finish day" review. No weekly review.
6. **Reminders:** one `remindAt` plus one deadline reminder per task
   (`task.model.ts`), with 1-day, 3-day and 1-week lead times (#10977).
   - Android: exact alarms, an optional alarm style, and Done or Snooze on the
     notification.
   - No location reminders.
7. **Time tracking:**
   - Time per task per day, estimates, idle detection and reminders to track.
   - Time is added or corrected per day as a duration, past days included.
   - Worklog CSV export; worklog upload to Jira, OpenProject, Redmine and GitLab.
   - No start and end timestamps per tracking session (#6378). One timer at a time
     (#5832).
8. **Focus:**
   - Pomodoro, Flowtime and countdown modes, with an optional tick or white-noise
     sound.
   - Optional full-screen breaks on desktop.
   - Floating desktop task widget.
9. **Views:** list, Kanban, Eisenhower matrix, custom tag-based boards, planner and
   schedule. No timeline or Gantt view.
10. **Habits:** simple counters, with optional streaks.
11. **Notes:** markdown task notes, project notes, pasted images (stored locally,
    not synced).
12. **Collaboration:** only through Plainspace.
13. **Developer integrations:**
    - Built in: Jira and CalDAV. Bundled plugins: GitHub, GitLab, Gitea/Forgejo,
      Linear, Redmine, Azure DevOps, ClickUp, Trello, Nextcloud Deck and
      OpenProject.
    - Per-field two-way sync for the plugin providers and CalDAV. Jira can move
      an issue's status when a task starts or is done.
14. **Consumer integrations:**
    - The URL scheme, which iOS Shortcuts can call.
    - Importers for Todoist and TickTick.
    - No Zapier or email-to-task.
15. **Extensibility:**
    - Plugin API with UI entry points and custom issue providers.
    - Local REST API on desktop.
    - MIT licence.
16. **Platforms:**
    - Desktop: Windows, macOS and Linux (AppImage, deb, rpm, snap, Flatpak).
    - Web/PWA, Android (Play, F-Droid) and iOS (App Store).
    - One Android widget: up to 20 of Today's tasks, tap to complete, no adding.
    - iOS Home Screen quick actions: New task, Today, Inbox.
    - No watch apps, no iOS widget.
17. **Mobile polish:** bottom navigation below 600px with a choosable second slot
    (#10990), swipe gestures, larger touch targets (#10975), long-press menus in
    the side navigation (#10992). Users still call it clunky and dated (#9225,
    #4864, both open).
18. **Sync:** SuperSync (beta, end-to-end encrypted, self-hostable), Dropbox,
    Nextcloud, OneDrive, WebDAV and local file.
    - Some conflicts fall back to a whole-dataset "keep local or remote" dialog.
    - #7892 (Android data reset) and #9256 (SuperSync data could not be restored)
      are closed after #10847 and #10855. Open reports: #11049 (Linux snap
      IndexedDB corruption), #11184 (Dropbox on iOS), #11344 (server-migration
      snapshot rejected) and #11192 (task reappearing).
19. **Privacy:** no account and no telemetry; data stays on the device unless
    you sync it.
    - Encryption (Argon2id + AES-GCM) is required on SuperSync and optional on
      the file-based providers.
    - Automatic local backups on desktop, Android and iOS; full JSON export.
20. **Price:** free, no paid tier, no ads.
21. **AI:** nothing built in.
22. **Customization:** 16 built-in themes plus custom CSS themes, 56 configurable
    shortcuts, feature toggles, 28 languages.
23. **First run:**
    - New installs start with fewer features switched on, with first-run hints, a
      quick tour on the first task, an explanation of Today and the Inbox at the
      end of the first run (#10913) and a guided tour in the Help menu.
    - Reviews (snippet) and #9225 still call it "intimidating" or "overwhelming".

### Unreleased on master

Everything the 2026-10 snapshot listed here shipped in v19.3.0 (2026-10-23) or
v19.3.1 (2026-10-25) and is now in the baseline. Merged after v19.3.1, up to
`0df0375` (2026-11-01). Re-score these when they ship:

- **Planning:** "Finish the week" on Fridays: time per day, a weekly reflection
  and a Plan tab for next week (#11259). No weekly review exists in v19.3.1.
- **Capture and platforms:**
  - add a task from the Android widget (#11317)
  - New task, Today and Inbox in the desktop dock menu and Windows jump list
    (#11017)
- **Time tracking:** opt-in logging of finished sessions as CalDAV events with real
  start and end times (#11181, closes #6378; in-app per-session times and
  timesheet editing are still missing).
- **Views:** multi-tag filtering in the view customizer (#11095).
- **Reminders and focus:**
  - looping bell for alarm-style reminders on desktop (#11015)
  - stale and lost Android reminders fixed (#11323)
  - Android background reminders for WebDAV and Nextcloud (#11364)
  - opt-in web notification at session or break end (#11316)
  - explicit cancel of a running session (#11040)
- **First run:** calmer defaults for new installs (#11315), empty-list
  explanations (#11176), time-tracking switch on the Time & Tracking tab (#11363).
- **Extensibility:** plugin hooks and a tracking API (#11359), help for AI
  assistants writing plugins (#11366, #11345).
- **Sync:** push pending operations when the mobile app goes to the background
  (#11330); keep pending edits on a catch-up file snapshot, re-landed (#11171).
- **In flight, not merged:** Smart Lists, saved views (#11349, for #10347);
  recurring deadlines (#11279, draft); iOS due-task badge (#11346, a badge, not a
  widget).

### TickTick

| #   | SP is          | Why                                                                                                                                                                    |
| --- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Worse          | Smart Recognition parses dates and repeats; AI voice add; email to task; Siri, Google Assistant and Alexa                                                              |
| 2   | Worse          | Subtasks five levels deep plus checklists, folders, saved AND/OR filters (Premium)                                                                                     |
| 3   | Tie            | TickTick: end after N, specific dates, holidays. SP: nth weekday, last day, skip overdue, pause                                                                        |
| 4   | Worse          | Day, 3-day, week, month and year views; two-way Google (one calendar), iCloud, CalDAV                                                                                  |
| 5   | Better         | TickTick has "Plan your day" and drag to calendar. It has no capacity view, no flowing schedule, no end-of-day review                                                  |
| 6   | Worse          | Up to five reminders per task (two free), Constant Reminder that rings through Do Not Disturb, location reminders (platform support conflicts between sources)         |
| 7   | Better, by far | TickTick logs focus sessions against tasks; no timesheet, export or worklog found                                                                                      |
| 8   | Tie            | TickTick: strict mode, watch, cross-device focus, white noise (SP has one too). SP: more modes, enforced breaks, desktop widget                                        |
| 9   | Slightly worse | Both have list, Kanban, Eisenhower and calendar; TickTick adds a timeline (Premium)                                                                                    |
| 10  | Worse          | Habit tracker with goals, streaks, heatmaps and watch complications                                                                                                    |
| 11  | Worse          | Note lists, markdown editor, desktop sticky notes                                                                                                                      |
| 12  | Worse          | Shared lists of up to 29 members, assignees, comments, permissions                                                                                                     |
| 13  | Better, by far | No native Jira, GitHub or GitLab integration; only through Zapier, IFTTT or Zoho Flow                                                                                  |
| 14  | Worse          | Zapier, IFTTT, Gmail add-on, two-way Notion sync, Telegram, email to task                                                                                              |
| 15  | Better         | TickTick has an open API, an official MCP server and a CLI, but no plugins and it is closed source                                                                     |
| 16  | Worse          | Apple Watch, Wear OS, iOS widgets and Live Activities, browser extensions. SP packages better for Linux                                                                |
| 17  | Worse          | App Store Editors' Choice                                                                                                                                              |
| 18  | Worse          | Nothing to set up. Complaints are slow calendar sync and occasional delays, not data loss                                                                              |
| 19  | Better, by far | Account required, no end-to-end encryption, not offline-first, CSV export. Operated by Appest                                                                          |
| 20  | Better         | Premium US$49.99/yr (read), US$4.99/month in the App Store. The free tier caps lists at 9, tasks per list at 99, reminders per task at 2, members at 2 and habits at 5 |
| 21  | Worse          | AI Assistant (2026-10), AI voice add, recording transcription                                                                                                          |
| 22  | Better         | Themes only, against SP's custom CSS, shortcuts and feature toggles                                                                                                    |
| 23  | Worse          | Reviewers find it easy to start; Zapier calls it a power-user tool next to Todoist                                                                                     |

- **Price:**
  - Premium US$49.99/yr, previously $35.99. Third-party trackers report the
    change in 2026-08/09; the pricing page did not announce it.
  - Education discount 25%.
- **Ratings:**
  - Google Play: 4.6 from about 166K reviews, 10M+ installs.
  - App Store US: 4.9 from about 47K ratings (read, 2026-11), Editors' Choice.
- **2026 releases:**
  - 8.0 (Jan): suggested tasks, year view.
  - Official MCP server (Apr).
  - AI voice add and transcription (Apr).
  - Search filters (Jun).
  - Constant Reminder through Do Not Disturb on iOS 26 (Jun).
  - AI Assistant (2026-10-08, snippet; plan and limits unknown).
  - iOS 27 support with Siri AI task creation and extra-large widgets (snippet).
  - 8.2.41 on iOS (read): iPhone Duo layout, several Eisenhower matrix views and an
    assignee filter for shared lists.
- **Sources** (2026-11; upgrade page and App Store read, the rest snippet; the help-center pages came back truncated): [upgrade](https://ticktick.com/upgrade) ·
  [price change](https://vyneron.com/en/blog/ticktick-pricing-2026) ·
  [help center](https://help.ticktick.com/) ·
  [what's new](https://help.ticktick.com/articles/7082552170989486080) ·
  [AI features](https://help.ticktick.com/articles/7444685542580551680) ·
  [security](https://ticktick.com/security) ·
  [Play](https://play.google.com/store/apps/details?id=com.ticktick.task) ·
  [App Store](https://apps.apple.com/us/app/ticktick-to-do-list-calendar/id626144601)

### Todoist

| #   | SP is          | Why                                                                                                                                                                                                          |
| --- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Worse, by far  | Quick Add (redesigned for everyone 2026-10-08) parses `#project /section p1 !reminder {deadline}`; Ramble voice capture in 38 languages, also on widgets; tasks from photos and PDFs; email forwarding (Pro) |
| 2   | Worse          | Sub-projects, nested subtasks, labels, a filter query language with 150 saved filters on Pro. Limits: 5 projects and 3 filters free, 300 tasks per project                                                   |
| 3   | Slightly worse | Same power, typed in plain English ("every 3rd friday", "every!")                                                                                                                                            |
| 4   | Worse          | Google or Outlook on every plan; the calendar layout is Pro-only                                                                                                                                             |
| 5   | Better         | Durations and time-blocking are Pro-only; no start dates; no capacity view or end-of-day review                                                                                                              |
| 6   | Worse          | Pro: several reminders, location reminders, urgent full-screen alarm. Free: automatic reminders and one urgent reminder per task                                                                             |
| 7   | Better, by far | No native time tracking; Toggl's extension fills the gap                                                                                                                                                     |
| 8   | Better, by far | No native focus timer                                                                                                                                                                                        |
| 9   | Better         | List, board and calendar (Pro). No Eisenhower matrix, planner or schedule                                                                                                                                    |
| 10  | —              | Karma points, goals and streaks, but no habit tracker                                                                                                                                                        |
| 11  | Tie            | Descriptions and comments                                                                                                                                                                                    |
| 12  | Worse, by far  | Shared projects, team workspaces, roles, Business plan                                                                                                                                                       |
| 13  | Better         | No official Jira or GitHub integration; Jira only through a third-party app                                                                                                                                  |
| 14  | Worse          | Slack, Zapier, Make, n8n, Gmail and Outlook, five browser extensions, Siri, Google Assistant, Alexa                                                                                                          |
| 15  | Tie            | Todoist: unified API v1, official MCP server and CLI, large ecosystem. SP: plugins that add UI, open source                                                                                                  |
| 16  | Worse          | Apple Watch, Wear OS, Vision Pro, widgets                                                                                                                                                                    |
| 17  | Worse, by far  | Its reputation is the polished reference; PCMag Editors' Choice                                                                                                                                              |
| 18  | Worse          | Invisible sync once signed in                                                                                                                                                                                |
| 19  | Better, by far | Online-first: you must be signed in, and unsynced changes can be lost if the app closes. No end-to-end encryption; backups leave out completed tasks                                                         |
| 20  | Better         | Pro US$7/month or $60/yr since 2025-12-10 (monthly price up 40%)                                                                                                                                             |
| 21  | Worse          | Ramble, Task Assist, Filter Assist, Email Assist, Task Capture Assist (left beta 2026-10-22)                                                                                                                 |
| 22  | Better         | Themes only                                                                                                                                                                                                  |
| 23  | Worse          | Clean and minimal; easy to start                                                                                                                                                                             |

- **Price:**
  - Pro: US$7/month or $60/yr. Business: $10/user/month or $96/user/yr.
  - Pro Legacy subscribers keep the old price but get no features released after
    2025-12-10.
- **Ratings** (sources conflict):
  - Google Play: 4.4–4.6 from about 265–300K reviews, 10M+ installs.
  - App Store: 4.8 from about 130K ratings (read, 2026-11).
  - About 30M users (2024).
- **2026 releases:**
  - Ramble generally available (Jan 21).
  - Old API endpoints switched off (about Feb).
  - Task Capture beta (Apr 21).
  - People tab beta (Apr 23).
  - Gmail extension retired (Jun 30).
  - Urgent reminders.
  - Calendar tasks coloured by priority, project or label, and the Android urgent
    full-screen alarm (Aug 20, read).
  - Redesigned Quick Add for everyone (Oct 8); durations without a date (Oct 1);
    Quick Find by task ID or link (Oct 15); Task Capture Assist out of beta
    (Oct 22).
  - Todoist Comms, a team chat tool linked to tasks, opened to first teams with a
    waitlist in late October (snippet).
  - `%` for labels is recognised in Quick Add on iOS (Aug 20, read); that it
    replaces `@` by the end of 2026 is unverified.
- **Sources** (2026-11; pricing and the 2026 changelog read, first 100K characters of the changelog only; the rest snippet):
  [pricing update](https://www.todoist.com/help/articles/todoist-pro-pricing-update-in-2025-bxBvHZuJZ) ·
  [usage limits](https://www.todoist.com/help/articles/usage-limits-in-todoist-e5rcSY) ·
  [offline](https://todoist.com/help/articles/use-todoist-while-offline-4rbaZw) ·
  [reminders](https://www.todoist.com/help/articles/introduction-to-reminders-9PezfU) ·
  [calendar](https://www.todoist.com/help/todoist/integrations/use-the-calendar-integration-rCqwLCt3G) ·
  [backups](https://www.todoist.com/help/articles/download-or-restore-backups-in-todoist-ywaJeQbN) ·
  [2026 changelog](https://www.todoist.com/help/todoist/product-updates/2026-changelog-HD3jJAtLd)

### To Do List (Splend Apps)

| #   | SP is           | Why                                                                                                                         |
| --- | --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1   | Worse on phones | Voice entry, quick add from the notification bar, batch add, clipboard capture. Some 2026 reviews say 5.x removed quick add |
| 2   | Better, by far  | Lists only; no documented subtasks, priorities or attachments; no manual reordering                                         |
| 3   | Better          | Repeat rules are undocumented; reviews report finished recurring tasks coming back as overdue                               |
| 4   | Better          | No calendar view; tasks sync with Google Tasks                                                                              |
| 5   | Better, by far  | No planning features                                                                                                        |
| 6   | Tie             | Reminders are read aloud; SP has exact alarms, an alarm style and Done/Snooze actions                                       |
| 7   | Better, by far  | None                                                                                                                        |
| 8   | Better, by far  | None                                                                                                                        |
| 9   | Better          | Lists only                                                                                                                  |
| 10  | —               | None                                                                                                                        |
| 11  | Better          | Basic notes                                                                                                                 |
| 12  | Tie             | Neither has collaboration                                                                                                   |
| 13  | Better, by far  | None                                                                                                                        |
| 14  | Tie             | Two-way Google Tasks sync                                                                                                   |
| 15  | Better          | None                                                                                                                        |
| 16  | Better          | Android only. Two widgets (a counter and a list) against SP's one                                                           |
| 17  | Worse           | Simple and single-purpose. 2026 reviews complain about ads and glitches since 5.x                                           |
| 18  | Mixed           | Google Tasks sync needs no setup on Android; SP syncs across every platform but asks you to pick a provider                 |
| 19  | Better          | Shows ads. Its Data safety label says no data is collected, which is unusual for an ad-supported app (unverified)           |
| 20  | Better          | Free with ads; one-time ad removal (price unverified); included in Play Pass                                                |
| 21  | Tie             | None                                                                                                                        |
| 22  | Better          | Limited theming                                                                                                             |
| 23  | Worse, by far   | Nothing to learn                                                                                                            |

- **Ratings:**
  - Google Play: 4.6 from about 933–960K reviews, 10M+ installs.
  - AppBrain estimates about 41M installs.
- **Developer:** Splend Apps, Poland. Version 5.1.15 (APKPure, read; 5.1.14 on 2026-10-13); listing updated 2026-10-19. Nothing but bug fixes since the 2026-10 snapshot.
- **Market position:**
  - It has the most reviews of any dedicated to-do app on Play, but every major
    to-do app shows the same 10M+ install badge.
  - Review counts for the others: Google Tasks about 612K, Microsoft To Do about
    470K, Todoist about 265–300K, TickTick about 166K.
  - Google Keep, with 1B+ installs, is larger than all of them.
- **Why it succeeds** (inference):
  - its title is the exact search term
  - about ten years on the store
  - nothing to learn
  - widgets and a notification-bar entry keep it visible
  - free, and cross-promoted from a publisher with about 500M installs
- **Sources** (2026-11, snippet; [APKPure](https://apkpure.com/to-do-list/com.splendapps.splendo) read for versions and features):
  [Play](https://play.google.com/store/apps/details?id=com.splendapps.splendo) ·
  [AppBrain](https://www.appbrain.com/app/to-do-list/com.splendapps.splendo) ·
  [Galaxy Store](https://galaxystore.samsung.com/detail/com.splendapps.splendosum)

## Specialists

Time tracking is split in two, because the specialists beat SP on one half and
lose on the other. "—" means not scored; [README.md](README.md#competitor-set)
says which dimensions each group is scored on. OpenTodo is scored on every
dimension, in [its own section](#privacy-first-opentodo).

| #   | Dimension                               | Toggl Track    | Clockify       | Sunsama        | Akiflow        | Motion         | Tasks.org | Vikunja | Things 3       |
| --- | --------------------------------------- | -------------- | -------------- | -------------- | -------------- | -------------- | --------- | ------- | -------------- |
| 4   | Calendar                                | —              | —              | Worse          | Worse          | Worse          | —         | —       | —              |
| 5   | Daily planning and time-blocking        | —              | —              | Worse          | Worse          | Mixed          | —         | —       | —              |
| 7   | Time tracking: tracking tied to tasks   | Better         | Better         | Better         | Better, by far | Better         | Better    | Better  | —              |
| 7   | Time tracking: time entries and editing | Worse          | Worse          | —              | —              | —              | —         | —       | —              |
| 8   | Focus and breaks                        | Better         | Better         | —              | —              | —              | —         | —       | —              |
| 13  | Developer integrations                  | Better         | Better         | Better         | Better         | Better, by far | —         | —       | —              |
| 19  | Offline, privacy, ownership             | Better, by far | Better, by far | Better, by far | Better, by far | Better, by far | Better    | Better  | Better, by far |
| 20  | Price                                   | Better         | Better         | Better, by far | Better, by far | Better, by far | Better    | Better  | Better         |

- **Must be best, not yet met:**
  - **Time entries** (dimension 7): Toggl and Clockify record start and end times
    on every entry and let you fix or add time in a timesheet or calendar (#6378,
    #7888, #7890).
  - **Daily planning** (dimension 5):
    - Sunsama and Akiflow add weekly planning and review rituals, which SP doesn't
      have.
    - All three planners sync calendars both ways with Google, Outlook and iCloud.
      SP does this for Google and CalDAV (iCloud included) through plugins; Outlook
      is read-only.
- **Met:**
  - privacy and price against all eight specialists
  - developer integrations against the five scored on it
  - focus against the time trackers
  - time tracking tied to tasks against the seven scored on it

### Time trackers: Toggl Track, Clockify

- **Toggl Track:**
  - "New Toggl" (formerly Toggl 2.0) became the flagship on 2026-09-08 (read).
    Classic Track continues. Releases since are team features: capacity
    management, forecasting, time accounting and shareable reports.
  - Paid Starter is US$9–12 per user per month, Premium US$16–24 (read). The free
    plan is shown as up to 3 users on the pricing FAQ; third-party pages still say
    5 (conflict).
  - The new iOS app is rated 3.6 from 8 ratings (snippet), so "mature mobile
    apps" holds for Classic Track only.
  - No Linux desktop app.
- **Clockify:**
  - Activity monitoring launched in 2026-09 (read): a desktop agent records apps,
    sites, input activity and optional screenshots. It is on Pro (US$7.99–9.99),
    visible to admins only, so it is outside the personal target.
  - Plans (read): Basic US$3.99–4.99, Standard 5.49–6.99, Pro 7.99–9.99,
    Enterprise 11.99–14.99 per user per month.
  - The free plan was cut (2026-04-21 comes from a snippet; the help page gives no
    date): up to 5 users, PDF-only exports, a
    31-day report range, and billable rates and estimates moved to paid plans.
  - Paid plans start at US$3.99 per user per month.
- **Both:**
  - Account required.
  - Neither can run several timers at once, so #5832 is not a gap against them.
- **SP better:**
  - no account
  - tasks with estimates that roll up
  - free worklog upload to Jira, OpenProject, Redmine and GitLab (Toggl's native
    Jira integration needs Premium)
  - free CSV export with chosen columns and rounding
  - Flowtime mode and enforced breaks
  - idle detection on Wayland
- **They are better:**
  - start and end times on every entry, and timesheet and calendar editing
  - automatic tracking of apps, sites and calendar events (SP's alpha App Auto
    Track plugin only suggests a task from the active window)
  - a timer button in about 150 (Toggl) or 100 (Clockify) websites
  - billable rates, for client billing (outside the [target](README.md#target))
  - mature mobile apps
- **Sources** (2026-11, read unless marked):
  [Toggl pricing](https://toggl.com/pricing) · [Toggl product updates](https://toggl.com/product) ·
  [Toggl extension](https://github.com/toggl/track-extension) (read) ·
  [Clockify pricing](https://clockify.me/pricing) · [Clockify what's new](https://clockify.me/help/whats-new) ·
  [Clockify free-plan changes](https://clockify.me/help/administration/updates-to-clockify-free-plan) ·
  [Clockify extension](https://github.com/clockify/browser-extension) (read)

### Daily planners: Sunsama, Akiflow, Motion

- **Price** (read 2026-11; none has a free tier):
  - Sunsama: US$22 per month, or US$17 per month billed yearly. 14-day trial.
  - Akiflow: one Pro plan, US$34 per month, or US$19 per month billed yearly. The
    AI Meeting Assistant costs US$19 more.
  - Motion: Pro AI US$19 per seat (teams, annual) or US$29 (individual, annual),
    about US$49 on individual monthly billing (snippet); Business AI US$29–39. AI
    credit limits apply; 7-day trial.
- **Sunsama:**
  - Guided daily planning and shutdown, weekly planning and a weekly review.
  - Rule-based auto-scheduling that asks "Overcommitted?" when the day is full.
  - Two-way calendar sync with Google, Outlook and iCloud; CalDAV opened to all
    users in 2026-10 (read).
  - Sunny, an AI assistant included in Pro, and Autoplan, which builds a day from
    a braindump. A hosted MCP server with OAuth.
  - Integration previews 2.0 (2026-10-30): most fields of a connected task are
    editable and sync back, but Jira descriptions and many GitHub fields stay
    read-only.
  - Jira status is written back. GitHub is read-only, there is no GitLab, and
    tracked time is not sent back to the source tool.
  - No offline mode.
- **Akiflow:**
  - Universal inbox from Gmail, Slack and Teams.
  - Daily and weekly planning and shutdown rituals.
  - Two-way sync with Jira Cloud and GitHub (not re-verified).
  - 2026-10-08 (release 2.83): two-way iCloud Calendar sync, Travel Time blocks
    with leave-by reminders, an Apple Watch app. Task attachments (2026-09-24).
  - An MCP connector for Claude, ChatGPT and Cursor, included in paid plans.
  - Not re-verified: no GitLab, no per-task timer, no Linux app.
- **Motion:**
  - Continuous AI auto-scheduling with deadline estimates and overbooking
    warnings.
  - No native developer integrations.
  - Now a work-management suite: docs, chat, an AI note-taker, and on Business
    time tracking and Gantt. No public changelog (404).
  - Users complain that the plan "keeps reshuffling itself".
- **SP better:**
  - GitLab, Gitea, Redmine, OpenProject and Azure DevOps
  - writes back to GitHub, which Sunsama doesn't
  - worklog upload
  - real time tracking
  - a day-by-day capacity view in the planner
  - free, offline and Linux
- **They are better:**
  - weekly rituals (SP's "Finish the week" is on `master`, unreleased)
  - two-way Outlook sync
  - one-key auto-scheduling
  - email and chat as task sources
- **Sources** (2026-11; Sunsama and Akiflow changelogs and pricing, Motion pricing read; the rest snippet):
  [Sunsama changelog](https://sunsama.canny.io/changelog) ·
  [Sunsama pricing](https://www.sunsama.com/pricing) ·
  [Akiflow changelog](https://product.akiflow.com/changelog) ·
  [Akiflow pricing](https://akiflow.com/pricing) ·
  [Motion pricing](https://www.usemotion.com/pricing) ·
  [Sunsama daily planning](https://help.sunsama.com/docs/daily-planning) ·
  [Sunsama auto-scheduling](https://help.sunsama.com/docs/timeboxing-auto-scheduling) ·
  [Sunsama GitHub](https://help.sunsama.com/docs/github-integration) ·
  [Akiflow rituals](https://akiflow.featurebase.app/en/help/articles/0805246-rituals) ·
  [Akiflow Jira](https://akiflow.featurebase.app/en/changelog/boom-jira-software-cloud-2-ways-sync-integration) ·
  [Motion integrations](https://www.usemotion.com/help/settings/integrations/reference-integrations/native-integrations)

### Privacy-first: Tasks.org, Vikunja, Things 3

- **Tasks.org** (GPL-3.0, Android; desktop early access since 2026-04, with a beta
  channel and signed Windows builds since 15.13 on 2026-10-13):
  - **SP better:**
    - SP has no telemetry in any build. Tasks.org's Play flavour includes Firebase
      Crashlytics and PostHog, on by default (read: `app/build.gradle.kts`,
      `Preferences.kt`); its F-Droid flavour has none. Desktop is unverified.
    - Tasks.org Cloud has no end-to-end encryption.
    - On Play, CalDAV sync costs from US$0.99/yr, and that tier includes the
      desktop app (read, 2026-11).
  - **Tasks.org better:**
    - Its data is iCalendar, which any CalDAV client opens, with DAVx⁵ and EteSync
      support.
    - Location reminders, widgets, Wear OS, multi-level subtasks, custom filters.
    - 15.12 (2026-09-11): a desktop MCP server for AI assistants and an Android
      content provider API (read via summary).
- **Vikunja** (AGPL-3.0, self-hosted):
  - **SP better:**
    - Vikunja is server-first, with no offline mode and no end-to-end encryption.
    - Time tracking is Pro only, self-hosted only, and Pro is a private beta behind
      a waitlist (read, 2026-11).
    - The mobile app is alpha; there is no official iOS app.
  - **Vikunja better:**
    - Multi-user self-hosting with a CalDAV endpoint.
    - Full ZIP export including attachments, and a generic CSV importer.
    - 2.7.0 (2026-10-02, read) added a built-in MCP server with read-only tokens;
      2.7.1 (2026-10-20) fixed 41 security advisories.
- **Things 3:** Apple only; syncing needs a free Things Cloud account. The vendor
  page (read) lists encryption in transit and at rest and does not mention
  end-to-end encryption. No built-in standard export was found (unverified). It
  is better on native polish: 3.25 (2026-10-21) added the iPhone Duo layout,
  windows and keyboard shortcuts; 3.23 reworked repeating to-dos. Mac is US$49.99
  (read).
- **Ideas worth checking against the principles:**
  - DAVx⁵ through Android's tasks provider, as Tasks.org does. This is a narrower
    route to #2719 than full two-way CalDAV.
  - A "what syncs on each backend" table in the docs.
  - An Exodus Privacy report for each SP build, as proof that there are no
    trackers.
- **Sources** (2026-11, read unless marked; Tasks.org changelog and pricing, Vikunja changelog and Pro page, Things release notes read):
  [Tasks.org changelog](https://github.com/tasks/tasks/blob/main/CHANGELOG.md) ·
  [Tasks.org pricing](https://tasks.org/pricing) ·
  [Vikunja 2.7.0](https://vikunja.io/changelog/vikunja-2.7.0-was-released/) ·
  [Vikunja Pro](https://vikunja.io/pro) ·
  [Things release notes](https://culturedcode.com/things/support/articles/2409121/) ·
  [Tasks.org sync](https://github.com/tasks/docs/blob/main/docs/sync.md) ·
  [Tasks.org build](https://github.com/tasks/tasks/blob/main/app/build.gradle.kts) ·
  [Exodus](https://reports.exodus-privacy.eu.org/en/reports/search/org.tasks/)
  (snippet; 503 in 2026-11) ·
  [Vikunja import and export](https://github.com/go-vikunja/website/blob/main/src/content/help/import-and-export.mdx) ·
  [Vikunja pricing](https://github.com/go-vikunja/website/blob/main/src/pages/pricing.astro) ·
  [Things Cloud](https://culturedcode.com/things/support/articles/2803586/)

### Privacy-first: OpenTodo

OpenTodo (AGPL-3.0) is a Go server with one SQLite file, a React PWA and iOS and
Android apps that open your server. First commit 2026-10-10, v1.0.0 on
2026-11-07, v1.18.0 on 2026-12-10. One maintainer; 3,257 of its 4,398
commits are authored or co-authored by an AI agent. Its tasks live on every
device and sync through a server you run, or rent on PikaPods or InstaPods. 1,433 GitHub stars on
2026-12-11 (read; SP: 24,545). Verdicts are from SP's side, against SP v20.3.2.

| #   | Dimension                               | Group         | OpenTodo          |
| --- | --------------------------------------- | ------------- | ----------------- |
| 1   | Quick capture                           | Must not lose | Worse             |
| 2   | Organization                            | Must not lose | Worse             |
| 3   | Recurrence                              | Tracked       | Slightly worse    |
| 4   | Calendar                                | Must not lose | Worse             |
| 5   | Daily planning and time-blocking        | Must be best  | Slightly worse    |
| 6   | Reminders                               | Must not lose | Worse             |
| 7   | Time tracking: tracking tied to tasks   | Must be best  | Better            |
| 7   | Time tracking: time entries and editing | Must be best  | Worse             |
| 8   | Focus and breaks                        | Must be best  | Mixed             |
| 9   | Views                                   | Tracked       | Tie               |
| 10  | Habits                                  | Won't compete | Worse, by far     |
| 11  | Notes                                   | Tracked       | Worse, by far     |
| 12  | Collaboration                           | Won't compete | Worse, by far     |
| 13  | Developer integrations                  | Must be best  | Better, by far    |
| 14  | Consumer integrations                   | Tracked       | Worse             |
| 15  | Extensibility                           | Tracked       | Mixed             |
| 16  | Platforms and widgets                   | Must not lose | Better on desktop |
| 17  | Mobile polish                           | Must not lose | —                 |
| 18  | Sync reliability                        | Must not lose | Mixed             |
| 19  | Offline, privacy, ownership             | Must be best  | Mixed             |
| 20  | Price                                   | Must be best  | Slightly better   |
| 21  | AI                                      | Open decision | Worse             |
| 22  | Customization                           | Tracked       | Slightly better   |
| 23  | First run                               | Must not lose | Mixed             |

- **Must be best, not yet met against OpenTodo:**
  - **Time entries** (7): every entry has a start, an end and a note, and is
    edited in the task's list of entries. SP keeps a duration per day (#7888,
    #7890).
  - **Daily planning** (5): re-plan the rest of the day in one step with a
    preview, recurring "frames" for kinds of work (deep work 9–11), "slots" that
    hold several small tasks in one block, a Today limit, and a seven-step
    guided weekly review with a review interval per project. SP has the planner
    with capacity, the schedule, Finish day and the Friday wrap-up (v20.0.0).
  - **Focus** (8): one session across devices (start on the phone, pause on the
    laptop), shown on a Home Assistant card or in a terminal. SP is better on the
    desktop: enforced full-screen breaks, the floating widget and the tray
    countdown (v20.3.0).
  - **Self-hosting** (19): `docker run` with one volume, no configuration, one
    SQLite file, amd64 and arm64, about 20 MB of memory idle, and install pages
    for 21 platforms (Unraid, TrueNAS, Synology, Umbrel, CasaOS, Home Assistant
    add-on, Helm, Coolify, PikaPods and more). Self-hosted SuperSync needs a
    clone of the repository, PostgreSQL and Caddy, a public domain with ports 80
    and 443, and SMTP; its README calls support for it limited.
- **SP better:**
  - Developer integrations: OpenTodo only imports open GitHub and GitLab issues
    assigned to you, read-only, and writes nothing back. No Jira, Linear,
    Redmine or OpenProject, no worklogs.
  - Tracking tied to tasks: idle detection, reminders to track and worklog
    upload. Neither OpenTodo's docs nor its web source mention idle detection.
  - Desktop: native apps on Windows, macOS and Linux with tray and floating
    widget. OpenTodo installs as a web app; its desktop shell is planned, not
    started.
  - No server and no account for one person; sync through storage you already
    have, or SuperSync for free. OpenTodo's phone apps first ask for a server
    address.
  - Plugin API with UI entry points and a community catalog; MIT licence.
  - 28 languages (OpenTodo: ten, plus four community translations), custom CSS
    and 56 configurable shortcuts. OpenTodo has a theme editor, VS Code theme
    import and optional Vim keys, and no custom CSS.
  - F-Droid today; OpenTodo's F-Droid build is still waiting.
- **OpenTodo better:**
  - **Capture:** quick add parses dates, times, projects, labels, priorities and
    estimates in ten languages; voice capture; share sheet; Chrome and Firefox
    extensions; email to task over IMAP; the assistant turns a brain dump or
    photos of notes into proposed tasks.
  - **Organization:** nested projects and subtasks, "Blocked by", a filter
    language with saved views and dashboards, custom fields, workspaces.
  - **Calendar:** two-way sync with iCloud, Fastmail, Nextcloud, Google,
    Outlook, Microsoft 365 or any CalDAV calendar; a CalDAV server for its own
    tasks; quarter and year views; tasks that span days.
  - **Reminders:** several per task (relative, deadline and absolute), a
    default reminder, location reminders on Android, and ntfy, Pushover and
    Gotify as channels.
  - **Sync conflicts:** every edit sets one field; the later edit of a field
    wins and notes merge character by character, so there is never a merge
    dialog. Unproven at scale: no public data-loss reports were found, and its
    user base is small and two months old.
  - **Integrations:** Home Assistant (HACS), n8n nodes, an Obsidian plugin and a
    two-way Markdown vault, webhooks, a REST API with an OpenAPI 3.1 file frozen
    for 1.x, the `ot` CLI in package managers, and MCP with OAuth for ChatGPT and
    Claude.
  - **Switching in:** 15 named importers with a switch guide each, SP's backup
    among them (tasks, repeats and tracked time; not boards, metrics, focus
    history or plugins).
  - **First try:** a public demo gives each visitor a private copy with sample
    data.
  - **AI:** a built-in assistant with the server's key, your own key or a local
    model, off by default; changes are proposed for review unless you let small
    ones skip it. SP has the bundled
    AI Command plugin, off by default (v20.0.0), and desktop MCP.
  - Habits with streaks and goals, linked notes with a graph, shared projects
    with roles and comments: outside SP's target ("won't compete" or tracked).
- **Ideas worth checking against the principles:**
  - One-container self-hosted SuperSync with the web app, no SMTP for a private
    install, and a LAN recipe without a public domain (#9400, #10591, #10660).
  - Self-hosting listings (Unraid, Umbrel, CasaOS, the Home Assistant add-on
    store, PikaPods) once that container exists.
  - Per-field merges for the conflicts that still reach the whole-dataset dialog
    (#10393).
  - A demo with sample data for the web app.
- **Sources** (2026-12, read unless marked; OpenTodo's repository at `c41d493`
  and its website's source, SP release notes v20.0.0–v20.3.2):
  [OpenTodo README](https://github.com/OpenTodoApp/OpenTodo/blob/main/README.md) ·
  [self-hosting handbook](https://github.com/OpenTodoApp/OpenTodo/blob/main/docs/self-hosting/README.md) ·
  [sync protocol](https://github.com/OpenTodoApp/OpenTodo/blob/main/docs/sync.md) ·
  [time tracking](https://github.com/OpenTodoApp/OpenTodo/blob/main/docs/time-tracking.md) ·
  [focus across devices](https://github.com/OpenTodoApp/OpenTodo/blob/main/docs/focus-devices.md) ·
  [issue import](https://github.com/OpenTodoApp/OpenTodo/blob/main/docs/issue-import.md) ·
  [calendar sync](https://github.com/OpenTodoApp/OpenTodo/blob/main/docs/calendar-sync.md) ·
  [task reminders](https://github.com/OpenTodoApp/OpenTodo/blob/main/docs/task-reminders.md) ·
  [switch from SP](https://github.com/OpenTodoApp/OpenTodo/blob/main/docs/switch/super-productivity.md) ·
  [roadmap](https://github.com/OpenTodoApp/OpenTodo/blob/main/ROADMAP.md) ·
  [website source](https://github.com/OpenTodoApp/OpenTodoWebsite) ·
  [SP releases](https://github.com/super-productivity/super-productivity/releases) ·
  [XDA review](https://www.xda-developers.com/vibe-coded-task-manager-made-me-question-why-i-was-still-using-clickup/)
  (snippet; reviewers call it early and unevenly polished). Mobile polish is not
  scored: neither app was compared by hand. open-todo.app, reddit.com and
  news.ycombinator.com were blocked.

## Gaps

Gaps where SP misses its group's bar, in the order the 2026-10 comparison ranked
them. The three rows before the last were added in review, unranked; the last
(self-hosting) was added with OpenTodo in 2026-12, also unranked. Rows whose
gap a release closed (Android app-icon shortcuts, priority in the add-task syntax, dates in the
user's language, all in v19.3.0) are removed; the Capture and Platforms verdicts
stand for the remaining gaps. A row is a prompt, not a
plan: it still has to pass
[Does it earn its place?](../feature-review-guide.md#does-it-earn-its-place).
Status values are defined in [README.md](README.md#monthly-refresh) (step 4).

| Gap                                                          | #     | Who has it                                                                | Issue                                                             | Status (2026-11)                                                                                         |
| ------------------------------------------------------------ | ----- | ------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Sync trust: data-loss reports, whole-dataset conflict dialog | 18    | TickTick, Todoist, OpenTodo (no merge dialog)                             | #10393 (#7892, #9256 closed); open reports #11049, #11184, #11344 | Partly released v19.3.0 (#10847, #10855); more on master (#11330, #11171)                                |
| Add a task from the Android widget                           | 1, 16 | TickTick, Todoist, To Do List                                             | #5139 (closed)                                                    | On master (#11317); draft PR #10612 is superseded                                                        |
| Multiple reminders per task                                  | 6     | TickTick, Todoist, OpenTodo                                               | #4331                                                             | —                                                                                                        |
| Two-way Outlook sync; creating CalDAV tasks                  | 4     | Todoist, planners, OpenTodo (Outlook); Tasks.org, OpenTodo (CalDAV tasks) | #3938, #2719 (#5001 closed as covered by the calendar plugins)    | Partly released v19.3.0 (#10991, #10989: CalDAV tasks)                                                   |
| Mobile UI refresh                                            | 17    | TickTick, Todoist                                                         | #9225, #4864, #7637                                               | Partly released v19.3.0 (#10975, #10990, #10992)                                                         |
| Start and end times per entry, timesheet editing             | 7     | Toggl Track, Clockify, OpenTodo                                           | #7888, #7890 (#6378 closed)                                       | Partly on master (#11181: opt-in CalDAV event log)                                                       |
| Weekly planning and review                                   | 5     | Sunsama, Akiflow, OpenTodo                                                | none                                                              | On master (#11259, "Finish the week")                                                                    |
| Nested subtasks                                              | 2     | TickTick, Todoist, Tasks.org, OpenTodo                                    | #2657                                                             | —                                                                                                        |
| iOS home-screen widget                                       | 16    | TickTick, Todoist                                                         | #6373                                                             | —                                                                                                        |
| Quick add from a notification                                | 1     | To Do List                                                                | none                                                              | —                                                                                                        |
| Voice capture                                                | 1     | TickTick, Todoist, To Do List, OpenTodo                                   | none                                                              | —                                                                                                        |
| Location reminders                                           | 6     | TickTick, Todoist, Tasks.org, OpenTodo (Android)                          | #5336                                                             | Proposal ([plan](../long-term-plans/location-based-reminders.md))                                        |
| Watch apps                                                   | 16    | TickTick, Todoist, Tasks.org                                              | none                                                              | —                                                                                                        |
| First run: time to first task, learning curve                | 23    | TickTick, Todoist, To Do List                                             | #8824                                                             | Partly released v19.3.0 (#10913); more on master (#11315)                                                |
| Saved filters                                                | 2     | TickTick, Todoist, OpenTodo                                               | #10347                                                            | PR open (#11349)                                                                                         |
| Focus: strict mode, focus across devices                     | 8     | TickTick; OpenTodo (across devices)                                       | none                                                              | —                                                                                                        |
| Self-hosted sync in one container: no SMTP, no public domain | 19    | OpenTodo                                                                  | #9400, #10591, #10660                                             | Partly released v19.2.0 (#10218: arm64 image, not yet tested on hardware; #10634: release-pinned images) |

## Speed benchmark

Not measured yet. The jobs are defined in [README.md](README.md#speed-benchmark).

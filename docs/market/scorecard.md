# Market scorecard

**Snapshot 2027-01, as of Jan 1, 2027** · SP v21.0.0, plus unreleased changes
on `master` up to `14bbedf472` · target, competitor set and method: [README.md](README.md)

How this snapshot was gathered:

- **SP facts** come from the 2026-10 reading of the code, re-checked
  every month since, most recently in 2027-01 against the 573 commits from
  `d65f06f` to `14bbedf472` and the issues and PRs linked in the gap list. Dimensions those commits do not touch
  carry forward. Later changes on `master` are listed under
  [Unreleased on master](#unreleased-on-master).
- **Competitor facts:** in 2027-01 the vendor changelogs, pricing pages and store
  listings were fetched again and are marked **read** on the Sources lines. Fetches
  summarise the page, so quotes are paraphrased. Facts from search excerpts stay
  **snippet**. Blocked or empty in 2027-01: reddit.com, most Google Play listings
  (truncated), apkpure.com, apkmirror.com, appbrain.com, apksum.com, aptoide.com
  and chrome-stats.com (403), efficient.app (429), and api.github.com for
  repositories other than SP's.
- Each **Sources** line gives the month checked; prices and ratings are as of
  that month. Check store ratings and prices directly before quoting them.

## Summary

- **Must be best:** SP is better than all three general todo apps on every
  must-be-best dimension except focus, where it ties with TickTick. Against the
  specialists it is better on privacy and price, and on developer integrations
  against the five scored on it. Three must-be-best dimensions are not met yet:
  - **Time tracking:** Toggl Track and Clockify are better on time entries and
    editing them.
  - **Daily planning:** SP's weekly wrap-up shipped in v20.0.0, so the
    weekly-ritual gap is closed and SP is now slightly worse, not worse, than
    Sunsama and Akiflow. They still lead on
    two-way Outlook sync and a guided daily plan; Sunsama also on one-key
    auto-scheduling.
  - **Focus:** a tie with TickTick.
- **Must not lose badly:** this is where the distance to "best on the market"
  is. SP loses to TickTick and Todoist on all eight of these dimensions.
- **To Do List:** SP wins on capability. It loses on the phone: first run, capture
  and polish.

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
| 21  | AI                               | Open decision | Worse          | Worse          | Slightly better |
| 22  | Customization                    | Tracked       | Better         | Better         | Better          |
| 23  | First run                        | Must not lose | Worse          | Worse          | Worse, by far   |

### SP baseline (v21.0.0)

1. **Capture**
   - The add-task bar parses `+project`, `#tag`, `@date`, `30m` estimates,
     recurrence such as `@every friday` and priority `p1`–`p3` (#10974). `@` dates
     follow the UI language and date order (#10970). `!deadline` exists but is off
     by default (`src/app/features/tasks/short-syntax.ts`).
   - The local REST API applies this syntax unless a request sets
     `isIgnoreShortSyntax`. The Android share sheet, MCP (#10251; tags, deadline
     and estimate since #11863, #11593), SuperSync AI capture (#10759), iOS share,
     the URL scheme and `.eml` drops store titles literally.
   - Android launcher shortcuts for New task, Today and Inbox (#10971); New task,
     Today and Inbox in the desktop dock menu and Windows jump list (#11017).
   - Add a task from the Android widget (#11317), into the widget's project
     (#11382, #11968); the iOS widget's plus opens the add-task bar (#12775).
   - A priority button in the add-task bar (#12278).
   - No voice capture: declined on 2026-12-18 in favour of a third-party Android
     app (#4856). The opt-in AI Command plugin points to the keyboard's dictation. No quick add from a notification.
2. **Organization:** projects, Inbox, tags, sections, project folders, priorities.
   - Tasks nest up to three levels in total (#12576, on by default;
     `src/app/util/nested-task.ts`). The third level is display-only, and older
     clients show it flat. Deeper nesting stays out of the core (#2657).
   - Saved views (Smart Lists, #11349 and follow-ups) in the side menu, with rules
     for tags (all or any), projects, planned and deadline dates, estimate, time
     spent, priority and untagged (`src/app/features/boards/boards.model.ts`).
     Views sync. Multi-tag filtering in the view customizer (#11095);
     filter by project folder (#12516), group by priority (#12204).
3. **Recurrence:**
   - Daily, weekly, monthly or yearly every N days, weeks, months or years.
   - Monthly by nth weekday or last day.
   - Repeat from the completion date, skip overdue, pause (optionally until a date,
     #12394), subtask templates.
   - Optional repeat end date (#10276), recurring deadlines (#11279), turn one
     future occurrence into a normal task (#11700), finish the next copy early
     (#12913). Missing: an end count, hourly,
     yearly by nth weekday.
4. **Calendar:**
   - The schedule has day, week and month views, a tray for tasks without a time
     (#11712) and overdue tasks in the day panel (#11703). A calendar-style week is
     off by default (#12501); drag sets a block's length (#12427).
   - iCal subscriptions, Outlook's included, are read-only.
   - The bundled Google Calendar and CalDAV Events plugins read, create, update
     and delete events, and can auto time-block tasks; opt-in all-day events for
     tasks planned without a time (#12779, #12777).
   - The CalDAV tasks (VTODO) provider syncs done, title and notes, can create and
     delete VTODOs when you opt in (#10991, #10989), and imports todos by default
     for new providers; opt-in push of planned date and deadline (#12721), nested
     levels on import (#12797).
   - Deadlines show in the schedule (#10310); the planner colours each calendar
     (#10965).
5. **Planning:**
   - A planner that opens with 15 days on desktop (5 on phones), loads more on
     scroll, and shows each day's capacity against work hours.
   - The schedule fits tasks around fixed blocks. Group drag in Today, tag views
     and the planner (#11635).
   - "Finish day" review, and on Fridays "Finish the week": time per day, a weekly
     reflection and a Plan tab for next week (#11259).
6. **Reminders:** one `remindAt` plus one deadline reminder per task
   (`task.model.ts`), with 1-day, 3-day and 1-week lead times (#10977).
   - Android: exact alarms, an optional alarm style that rings until acted on, at
     most 10 minutes (#12547), and Done or Snooze on the notification; background reminders for WebDAV and Nextcloud (#11364) and for
     repeating tasks (#11858).
   - Desktop: a looping bell for alarm-style reminders (#11015).
   - No location reminders.
7. **Time tracking:**
   - Time per task per day, estimates, idle detection and reminders to track.
   - Time is added or corrected per day as a duration, past days included.
   - Worklog CSV export, with time per project (#11639); worklog upload to Jira,
     OpenProject, Redmine and GitLab.
   - Opt-in logging of finished sessions as CalDAV or Google Calendar events with
     real start and end times (#11181, #12781). In the app there are still no start and end timestamps per
     session and no timesheet (#7888, #7890); a community Timesheet plugin exists
     (#11390). One timer at a time (#5832).
   - With SuperSync's opt-in live tracking, a timer can be continued from another
     device (#12522).
8. **Focus:**
   - Pomodoro, Flowtime and countdown modes, with an optional tick or white-noise
     sound; explicit cancel of a running session (#11040).
   - Optional full-screen breaks on desktop; opt-in notification at session or
     break end (#11316) and opt-in raising of the window (#11877).
   - Floating desktop task widget. No strict mode.
9. **Views:** list, Kanban, Eisenhower matrix, custom tag-based boards, saved views,
   planner and schedule. Gantt only through the bundled Task Dependencies plugin,
   experimental and off by default (#12239).
10. **Habits:** simple counters, with optional streaks, also for habits to avoid
    (#12078); sound and notification for timed habits (#12507).
11. **Notes:** markdown task notes, project notes, pasted images (stored locally,
    not synced).
12. **Collaboration:** only through Plainspace; shared tasks managed from the
    project menu (#12108), team ownership and claiming (#12100).
13. **Developer integrations:**
    - Built in: Jira. Bundled plugins: GitLab (moved from built in, #11547),
      OpenProject and CalDAV tasks (moved from built in, #12371), GitHub,
      Gitea/Forgejo, Linear, Redmine, Azure DevOps, ClickUp, Trello and
      Nextcloud Deck.
    - Per-field two-way sync for the plugin providers. Jira can move
      an issue's status when a task starts or is done; Azure DevOps pushes the
      done state.
    - Opt-in Jira deadline to due date (#10197), Linear backlog filter and
      sub-issues (#11276), GitLab estimates (#12538), GitHub imports of up to
      1,000 issues (#12508).
14. **Consumer integrations:**
    - The URL scheme, which iOS Shortcuts can call.
    - Importers for Todoist, TickTick and Microsoft To Do (#11893); the last covers
      all lists, completed tasks and dates (#12719) and reminders (#12386), and
      runs on phones (#12712).
    - No Zapier or email-to-task.
15. **Extensibility:**
    - Plugin API with UI entry points, custom issue providers, hooks and a
      tracking API (#11359). Plugins declare what data they send off the device
      (#11444).
    - Local REST API and MCP server on desktop; time-tracking control over MCP
      (#11860), tags, sections and priority over REST (#12715, #12785, #11922).
    - MIT licence.
16. **Platforms:**
    - Desktop: Windows, macOS and Linux (AppImage, deb, rpm, snap, Flatpak).
    - Web/PWA, Android (Play, F-Droid) and iOS (App Store).
    - Android widget: up to 20 tasks from Today, Overdue, the Inbox, a project or a
      tag (#12443), tap to complete, add tasks (#11317, #11382, #11988); follows
      other devices while the app is closed, SuperSync only (#13036).
    - iOS 17+ widget for Today, medium and large: up to 20 tasks, tap to complete,
      add button (#12212, #12775).
    - iOS Home Screen quick actions: New task, Today, Inbox.
    - Per-user Windows installs update themselves (#12755); start on system startup
      (#10780).
    - No watch apps.
17. **Mobile polish:** bottom navigation below 600px with a choosable second slot
    (#10990), swipe gestures, swipe from the right edge for the drawer (#11640),
    larger touch targets (#10975), long-press menus in the side navigation
    (#10992), reduced motion respected (#11452), a labelled bottom bar (#12286), iOS
    haptics (#12345), tap the circle to complete (#12859). Users still call it clunky and
    dated (#9225, open; the redesign request #4864 was closed as not planned).
18. **Sync:** SuperSync (beta, end-to-end encrypted, self-hostable), Dropbox,
    Nextcloud, OneDrive, WebDAV and local file.
    - Simpler SuperSync setup (#11442); the import conflict dialog lists the local
      changes at stake (#11726); actionable sync errors (#11653).
    - Keeps both sides after a WebDAV password change (#12699) or a new Dropbox or
      OneDrive sign-in (#12739); faster first sync (#12098).
    - Some conflicts still fall back to a whole-dataset "keep local or remote"
      dialog.
    - #11184 (Dropbox on iOS) and #11344 (server-migration snapshot) are closed by
      #11884 and #11380. Open reports: #11049 (Linux snap IndexedDB corruption;
      the thread points to a full disk). #11192 was traced to a third-party
      plugin.
19. **Privacy:** no account and no telemetry; data stays on the device unless
    you sync it.
    - Encryption (Argon2id + AES-GCM) is required on SuperSync and optional on
      the file-based providers.
    - Automatic local backups on desktop, Android and iOS; full JSON export.
20. **Price:** free, no paid tier, no ads.
21. **AI:** the bundled AI Command plugin, off by default, uses your own Anthropic
    key to add or change tasks and plan the day (#11443, #11494;
    `packages/plugin-dev/ai-command/`). Nothing else is built in.
22. **Customization:** 16 built-in themes plus custom CSS themes, 59 configurable
    shortcuts, feature toggles, 29 languages (Hebrew, right to left, #11087); task-count badges can be hidden
    (#11822).
23. **First run:**
    - New installs start with calmer defaults and fewer features switched on
      (#11315), with first-run hints, a first tip that offers importing from
      another app (#12051), a quick tour on the first task, empty-list
      explanations (#11176), an explanation of Today and the Inbox at the end of
      the first run (#10913) and a guided tour in the Help menu.
    - One prompt on the first screen in the user's language (#12764), a wider first
      window (#12752), and switched-off features findable in settings (#12757).
    - Reviews (snippet) and #9225 still call it "intimidating" or "overwhelming".

### Unreleased on master

Nothing user-visible: everything the 2026-12 snapshot listed here (#12108, #12100,
#12101, `d65f06f`) has shipped, and only a test and a CI fix (#13090, #13063) were
merged between v21.0.0 and `14bbedf472` (as of Jan 1, 2027).

- **In flight, not merged:** iOS due-task badge (#11346), iOS Live Activity for the
  tracked timer (#12948), Siri and Shortcuts "Add Task" (#12949).

### TickTick

| #   | SP is          | Why                                                                                                                                                                    |
| --- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Worse          | Smart Recognition parses dates and repeats; AI voice add; email to task; Siri, Google Assistant and Alexa                                                              |
| 2   | Worse          | Subtasks five levels deep plus checklists, folders, saved AND/OR filters (Premium)                                                                                     |
| 3   | Tie            | TickTick: end after N, specific dates, holidays. SP: nth weekday, last day, skip overdue, pause                                                                        |
| 4   | Worse          | Day, 3-day, week, month and year views; two-way Google (up to 3 accounts), iCloud, CalDAV; Outlook and Exchange events can be subscribed to                            |
| 5   | Better         | TickTick has "Plan your day" and drag to calendar. It has no capacity view, no flowing schedule, no end-of-day review                                                  |
| 6   | Worse          | Up to five reminders per task (two free), Constant Reminder that rings through Do Not Disturb, location reminders on iOS and Android                                   |
| 7   | Better, by far | TickTick logs focus sessions against tasks, also by hand; no timesheet, export or worklog found                                                                        |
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
| 18  | Worse          | Nothing to set up. Complaints are slow calendar sync and occasional delays; few data-loss reports found                                                                |
| 19  | Better, by far | Account required, no end-to-end encryption, not offline-first, CSV export. Operated by Appest                                                                          |
| 20  | Better         | Premium US$49.99/yr (read), US$4.99/month in the App Store. The free tier caps lists at 9, tasks per list at 99, reminders per task at 2, members at 2 and habits at 5 |
| 21  | Worse          | AI Assistant (2026-10; opens from widgets and Control Center since iOS 8.3.10), AI voice add, recording summary                                                        |
| 22  | Better         | Themes only, against SP's custom CSS, shortcuts and feature toggles                                                                                                    |
| 23  | Worse          | Reviewers find it easy to start; Zapier calls it a power-user tool next to Todoist                                                                                     |

- **Price:**
  - Premium US$49.99/yr, previously $35.99. Third-party trackers report the
    change in 2026-08/09; the pricing page did not announce it.
  - Education discount 25%.
- **Ratings:**
  - Google Play: 4.6 from about 168K reviews, 10M+ installs (read, 2027-01).
  - App Store US: 4.9 from about 48K ratings (read, 2027-01), Editors' Choice.
- **2026 releases:**
  - 8.0 (Jan): suggested tasks, year view.
  - Official MCP server (Apr).
  - AI voice add and transcription (Apr).
  - Search filters (Jun).
  - Constant Reminder through Do Not Disturb on iOS 26 (Jun).
  - Markdown symbols hidden while editing, collapsible sections, sort by created
    or modified time (Sep 15, read).
  - AI Assistant (2026-10-08, read): creates tasks, breaks down projects and
    reviews progress. "AI Features" are listed under
    Premium; usage caps and the AI provider are not stated.
  - iOS 27 support (read): Siri AI task creation, extra-large widgets, Live
    Activities in landscape and StandBy.
  - 8.2.41 on iOS (read): iPhone Duo layout, several Eisenhower matrix views and an
    assignee filter for shared lists.
  - Several saved Eisenhower Matrix views, each with its own rules (Nov 2, read).
  - iOS 8.3.10 (Nov 23, read): AI Assistant shortcuts from a widget, Control Center or a quick action. Android 8.3.0.2 (Nov 22, snippet). Mac 8.2.60
    (Nov 24, read): a floating AI Assistant widget.
  - Kanban section colours, except on Mac, and better import on the web (Dec 8,
    read). Android: search for tasks while scheduling (Dec 17, read).
- **Sources** (2027-01; upgrade page, what's new, AI features, calendar, location and focus help, Play and App Store read, the rest snippet):
  [upgrade](https://ticktick.com/upgrade) ·
  [price change](https://vyneron.com/en/blog/ticktick-pricing-2026) ·
  [help center](https://help.ticktick.com/) ·
  [what's new](https://help.ticktick.com/articles/7082552170989486080) ·
  [AI features](https://help.ticktick.com/articles/7444685542580551680) ·
  [Google Calendar](https://help.ticktick.com/articles/7055781593733922816) ·
  [location reminders](https://help.ticktick.com/articles/7055782395743567872) ·
  [focus records](https://help.ticktick.com/articles/7055781966800486400) ·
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
| 9   | Better         | List, board, table (Pro) and calendar (Pro). No Eisenhower matrix, planner or schedule                                                                                                                       |
| 10  | —              | Karma points, goals and streaks, but no habit tracker                                                                                                                                                        |
| 11  | Tie            | Descriptions and comments                                                                                                                                                                                    |
| 12  | Worse, by far  | Shared projects, team workspaces, roles, Business plan                                                                                                                                                       |
| 13  | Better         | Doist's Jira app only adds an issue as a task, one way; no standalone GitHub integration found, but Automations (beta, paid) connects GitHub and Linear. No worklogs                                         |
| 14  | Worse          | Slack, Zapier, Make, n8n, Gmail and Outlook, five browser extensions, Siri, Google Assistant, Alexa                                                                                                          |
| 15  | Tie            | Todoist: unified API v1, official MCP server and CLI, Automations (beta, 2026-11), large ecosystem. SP: plugins that add UI, open source                                                                     |
| 16  | Worse          | Apple Watch, Wear OS, Vision Pro, widgets                                                                                                                                                                    |
| 17  | Worse, by far  | Its reputation is the polished reference; PCMag Editors' Choice                                                                                                                                              |
| 18  | Worse          | Invisible sync once signed in                                                                                                                                                                                |
| 19  | Better, by far | Online-first: you must be signed in, and unsynced changes can be lost if the app closes. No end-to-end encryption; backups leave out completed tasks                                                         |
| 20  | Better         | Pro US$7/month or $60/yr since 2025-12-10 (monthly price up 40%)                                                                                                                                             |
| 21  | Worse          | Ramble, Task Assist, Filter Assist, Email Assist, Task Capture Assist (left beta 2026-10-22)                                                                                                                 |
| 22  | Better         | Themes only (all free since 2026-11-19), mobile tab bar with five choosable tabs                                                                                                                             |
| 23  | Worse          | Clean and minimal; easy to start                                                                                                                                                                             |

- **Price:**
  - Pro: US$7/month or $60/yr. Business: $10/user/month or $96/user/yr.
  - Pro Legacy subscribers keep the old price but get no features released after
    2025-12-10.
- **Ratings** (sources conflict):
  - Google Play: 4.4–4.6 from about 265–310K reviews, 10M+ installs (snippet).
  - App Store: 4.8 from about 132K ratings (read, 2027-01).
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
  - Todoist Comms, a team chat tool linked to tasks, included in team workspaces
    at no extra cost and "in active development" (FAQ read, 2026-12).
  - `%` is the label shortcut on every platform, and "`@` also works for now"
    (help pages read, 2026-12); a retirement date is unverified.
  - Project reordering and nesting by drag, rich text on iOS, Project Health AI
    analysis with a monthly limit (Nov 5–12, read).
  - All colour themes free on every plan (Nov 19, read).
  - Automations beta (Nov 27 update post, read): scheduled workflows, built in an
    in-app chat or by describing them to Claude or ChatGPT through an Automations
    MCP, with approval and AI steps. Still beta, on Pro and Business (read,
    2027-01).
  - Table layout (Pro and Business), subtasks in board cards, a configurable
    five-tab mobile bar, completed recurring tasks kept visible in Today (Nov 27,
    read).
  - Microsoft To Do importer on all plans (read, 2027-01): steps, notes, due dates,
    repeats and categories. Microsoft retires To Do on 2027-06-30.
  - The free plan includes 10 AI task-capture sessions a month, Ramble included
    (pricing read).
  - December (read): bulk deadlines with `D` and deadline shortcuts on phones, Ramble
    on Wear OS out of beta (Dec 3); postponing an overdue recurring task moves it to
    its next date after today (Dec 24). An opt-in experiment opens tasks and projects
    in their own desktop windows (Dec 2).
- **Sources** (2027-01; pricing, the 2026 changelog, the Jira, Automations, Comms, Microsoft To Do, usage-limit, offline, calendar and backup help pages and the App Store read; the rest snippet):

  [November update](https://www.todoist.com/help/todoist/product-updates/november-2026-a-system-that-sticks-cGAcdTqXz) ·
  [pricing](https://www.todoist.com/pricing) ·
  [Jira app](https://www.todoist.com/help/articles/use-jira-with-todoist-afaYgIVg) ·
  [Automations apps](https://www.todoist.com/help/automations/connect-your-apps/connect-your-apps-to-todoist-automations-GrcFN4ptg) ·
  [Microsoft To Do import](https://www.todoist.com/help/todoist/get-started/import-your-tasks-from-microsoft-to-do-to-todoist-X3sj3sRcO) ·
  [Comms FAQ](https://www.todoist.com/help/comms/get-started/todoist-comms-faq-rensoYRlR) ·
  [pricing update](https://www.todoist.com/help/articles/todoist-pro-pricing-update-in-2025-bxBvHZuJZ) ·
  [usage limits](https://www.todoist.com/help/articles/usage-limits-in-todoist-e5rcSY) ·
  [offline](https://todoist.com/help/articles/use-todoist-while-offline-4rbaZw) ·
  [reminders](https://www.todoist.com/help/articles/introduction-to-reminders-9PezfU) ·
  [calendar](https://www.todoist.com/help/todoist/integrations/use-the-calendar-integration-rCqwLCt3G) ·
  [backups](https://www.todoist.com/help/articles/download-or-restore-backups-in-todoist-ywaJeQbN) ·
  [2026 changelog](https://www.todoist.com/help/todoist/product-updates/2026-changelog-HD3jJAtLd)

### To Do List (Splend Apps)

| #   | SP is           | Why                                                                                                                                                                     |
| --- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Worse on phones | Voice entry, quick add from the notification bar, batch add, clipboard capture. The 5.1.17 listing still advertises quick add; some reviews say it is gone (unverified) |
| 2   | Better, by far  | Lists only; no documented subtasks, priorities or attachments; no manual reordering                                                                                     |
| 3   | Better          | Repeat rules are barely documented; reviews report finished recurring tasks coming back as overdue                                                                      |
| 4   | Better          | No calendar view; tasks sync with Google Tasks                                                                                                                          |
| 5   | Better, by far  | No planning features                                                                                                                                                    |
| 6   | Tie             | Reminders are read aloud; SP has exact alarms, an alarm style and Done/Snooze actions                                                                                   |
| 7   | Better, by far  | None                                                                                                                                                                    |
| 8   | Better, by far  | None                                                                                                                                                                    |
| 9   | Better          | Lists only                                                                                                                                                              |
| 10  | —               | None                                                                                                                                                                    |
| 11  | Better          | Basic notes                                                                                                                                                             |
| 12  | Tie             | Neither has collaboration                                                                                                                                               |
| 13  | Better, by far  | None                                                                                                                                                                    |
| 14  | Tie             | Two-way Google Tasks sync                                                                                                                                               |
| 15  | Better          | None                                                                                                                                                                    |
| 16  | Better          | Android only. Two widgets (a counter and a list)                                                                                                                        |
| 17  | Worse           | Simple and single-purpose. 2026 reviews complain about ads and glitches since 5.x                                                                                       |
| 18  | Mixed           | Google Tasks sync needs no setup on Android; SP syncs across every platform but asks you to pick a provider                                                             |
| 19  | Better          | Shows ads. Its self-declared Data safety label says no data is collected or shared and offers no deletion request (read)                                                |
| 20  | Better          | Free with ads; one-time ad removal (in-app purchases from US$2.99, read on a third-party page); included in Play Pass                                                   |
| 21  | Slightly better | None. SP has an opt-in AI plugin that uses your own key                                                                                                                 |
| 22  | Better          | Limited theming                                                                                                                                                         |
| 23  | Worse, by far   | Nothing to learn                                                                                                                                                        |

- **Ratings:**
  - Google Play: 4.6 (read) from about 976K reviews, 10M+ installs (snippet).
  - AppBrain estimates about 41M installs.
- **Developer:** Splend Apps, Poland. Version 5.1.20 (2026-12-15,
  snippet). Nothing but bug fixes since the 2026-10 snapshot.
- **Market position:**
  - It has the most reviews of any dedicated to-do app on Play, but every major
    to-do app shows the same 10M+ install badge.
  - Review counts for the others: Google Tasks about 612K, Microsoft To Do about
    470K, Todoist about 265–310K, TickTick about 168K.
  - Google Keep, with 1B+ installs, is larger than all of them.
- **Why it succeeds** (inference):
  - its title starts with the exact search term (now "To Do List - Tasks &
    Reminders")
  - about ten years on the store
  - nothing to learn
  - widgets and a notification-bar entry keep it visible
  - free, and cross-promoted from a publisher with about 500M installs
- **Sources** (2027-01, snippet; [Data safety](https://play.google.com/store/apps/datasafety?id=com.splendapps.splendo&hl=en), [developer page](https://play.google.com/store/apps/developer?id=Splend+Apps&hl=en_US) and [IndieTower](https://indietower.com/apps/android/com.splendapps.splendo) read; [APKPure](https://apkpure.com/to-do-list/com.splendapps.splendo) read in 2026-12, blocked in 2027-01):

  [Play](https://play.google.com/store/apps/details?id=com.splendapps.splendo) ·
  [AppBrain](https://www.appbrain.com/app/to-do-list/com.splendapps.splendo) ·
  [Galaxy Store](https://galaxystore.samsung.com/detail/com.splendapps.splendosum)

## Specialists

Time tracking is split in two, because the specialists beat SP on one half and
lose on the other. "—" means not scored; [README.md](README.md#competitor-set)
says which dimensions each group is scored on.

| #   | Dimension                               | Toggl Track    | Clockify       | Sunsama        | Akiflow        | Motion         | Tasks.org | Vikunja | Things 3       |
| --- | --------------------------------------- | -------------- | -------------- | -------------- | -------------- | -------------- | --------- | ------- | -------------- |
| 4   | Calendar                                | —              | —              | Worse          | Worse          | Worse          | —         | —       | —              |
| 5   | Daily planning and time-blocking        | —              | —              | Slightly worse | Slightly worse | Mixed          | —         | —       | —              |
| 7   | Time tracking: tracking tied to tasks   | Better         | Better         | Better         | Better, by far | Better         | Better    | Better  | —              |
| 7   | Time tracking: time entries and editing | Worse          | Worse          | —              | —              | —              | —         | —       | —              |
| 8   | Focus and breaks                        | Better         | Better         | —              | —              | —              | —         | —       | —              |
| 13  | Developer integrations                  | Better         | Better         | Better         | Better         | Better, by far | —         | —       | —              |
| 19  | Offline, privacy, ownership             | Better, by far | Better, by far | Better, by far | Better, by far | Better, by far | Better    | Better  | Better, by far |
| 20  | Price                                   | Better         | Better         | Better, by far | Better, by far | Better, by far | Better    | Better  | Better         |

- **Must be best, not yet met:**
  - **Time entries** (dimension 7): Toggl and Clockify record start and end times
    on every entry and let you fix or add time in a timesheet or calendar (#7888,
    #7890). SP's opt-in CalDAV and Google Calendar session log (#11181, #12781)
    records real start and end times outside the app only.
  - **Daily planning** (dimension 5): now slightly worse against Sunsama and
    Akiflow, no longer worse, because SP's weekly wrap-up shipped in v20.0.0.
    - All three planners sync calendars both ways with Google, Outlook and iCloud.
      SP does this for Google and CalDAV (iCloud included) through plugins; Outlook
      is read-only.
    - Sunsama and Akiflow guide the daily plan. Sunsama schedules a task with one key
      and builds a day with Autoplan; Akiflow's one-step actions only place or reflow
      tasks within today (read, 2027-01).
- **Met:**
  - privacy and price against all eight specialists
  - developer integrations against the five scored on it
  - focus against the time trackers
  - time tracking tied to tasks against the seven scored on it

### Time trackers: Toggl Track, Clockify

- **Toggl Track:**
  - "New Toggl" (formerly Toggl 2.0) became the flagship on 2026-09-08 (read).
    Classic Track continues. Team features since: capacity management,
    forecasting, time accounting, shareable reports, admin-submitted timesheets
    (2026-11-02), EU data hosting (2026-11-03).
  - Features for one person (read): My Activity (2026-10-22) turns recorded
    desktop activity into draft time entries to confirm; it stays on the device
    for 30 days unless the beta Auto mode sends it to Toggl AI. Planned tasks
    appear in Google or Outlook Calendar as focus blocks, and Toggl AI builds
    reports from a plain-language request (2026-11-19). A hosted MCP server and a CLI
    manage time entries and tasks (read).
  - December (read): one-way GitHub, Linear and Trello import, in beta and free on all
    plans while in beta; nothing is sent back. My Activity can also backdate a
    forgotten timer.
  - Paid Starter is US$9–12 per user per month, Premium US$16–24 (read). Core plans
    rise by around 10% from 2027-02-01; the new prices are not published yet (read). The free
    plan covers up to 3 users; the 5 users on third-party pages belonged to the
    Classic Track free plan (read).
  - The new iOS app is rated 4.7 from 171 US ratings (read, 2027-01); the Android app
    was rebuilt in 2026-11 (snippet). The new mobile app has widgets, an Apple Watch
    app, offline timers and Pomodoro (read).
  - No Linux desktop app (desktop docs read); the new desktop app tracks offline
    since 1.12.
- **Clockify:**
  - Activity monitoring launched in 2026-09 (read): a desktop agent records apps,
    sites, input activity and optional screenshots. It is on Pro (US$7.99–9.99),
    visible to admins only, so it is outside the personal target.
  - 2026-11 and 2026-12 releases are mostly team and admin features: per-seat add-on
    pricing, approval changes, custom roles (read). One helps individuals: bulk edit
    or delete of a day's entries (2026-12, read). An official hosted MCP server has a
    product page and was in use by 2026-10, though its help page still says "coming
    soon" (read).
  - Plans (read): Basic US$3.99–4.99, Standard 5.49–6.99, Pro 7.99–9.99,
    Enterprise 11.99–14.99 per user per month.
  - The free plan was cut (announced 2026-04-21 per a third party, read; the
    official page is undated): up to 5 users, PDF-only exports, a 31-day report
    range, 30 API requests per hour, and billable rates and estimates moved to
    paid plans.
  - iOS app 4.6 from 4.8K ratings (read, 2027-01).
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
  - automatic tracking of apps, sites and calendar events, and Toggl's drafts
    from recorded activity (SP's alpha App Auto Track plugin only suggests a task
    from the active window)
  - a timer button in 120+ (Toggl) or about 100 (Clockify) websites
  - billable rates, for client billing (outside the [target](README.md#target))
  - mature mobile apps
- **Sources** (2027-01, read unless marked):
  [Toggl pricing](https://toggl.com/track/pricing/) · [Toggl product updates](https://toggl.com/product) ·
  [Toggl My Activity](https://docs.toggl.com/my-activity) ·
  [Toggl price change](https://docs.toggl.com/toggl-prices-are-changing-from-february-1-2027) ·
  [Toggl integrations](https://docs.toggl.com/integrations-overview) ·
  [Toggl MCP and CLI](https://docs.toggl.com/toggl-mcp-and-cli) ·
  [Toggl mobile app](https://docs.toggl.com/toggl-mobile-app) ·
  [Toggl desktop app](https://docs.toggl.com/toggl-2-0-desktop-app) ·
  [Toggl iOS](https://apps.apple.com/us/app/toggl-track-time-plan-work/id6746402581) ·
  [Toggl extension](https://chromewebstore.google.com/detail/toggl-track-productivity/oejgccbfbmkkpaidnkphaiaecficdnfn?hl=en) ·
  [Clockify pricing](https://clockify.me/pricing) · [Clockify what's new](https://clockify.me/help/whats-new) ·
  [Clockify free-plan changes](https://clockify.me/help/administration/updates-to-clockify-free-plan) ·
  [Clockify MCP](https://clockify.me/mcp) and its
  [help page](https://clockify.me/help/integrations-and-add-ons/use-clockify-mcp-server-to-connect-to-ai-agent) ·
  [Clockify iOS](https://apps.apple.com/us/app/clockify-time-tracker/id1304431926) ·
  [Clockify extension](https://github.com/clockify/browser-extension) (2026-11)

### Daily planners: Sunsama, Akiflow, Motion

- **Price** (read 2027-01; none has a free tier):
  - Sunsama: US$22 per month, or US$17 per month billed yearly. 14-day trial.
    Custom-priced Enterprise plan.
  - Akiflow: one Pro plan, US$34 per month, or US$19 per month billed yearly.
    7-day trial, card required. The AI Meeting Assistant is an add-on at US$19
    per month (help center; not on the pricing page).
  - Motion: Pro AI US$19 per seat (teams, annual) or US$29 (individual, annual),
    US$49 on individual monthly billing; Business AI US$29–39 annual, US$49–69
    monthly. 7,500 or 15,000 AI credits per seat per month. The individual prices were
    re-read on third-party pages only in 2027-01. 7-day trial (App Store, read).
- **Sunsama:**
  - Guided daily planning and shutdown, weekly planning, a weekly review and a
    "This week" objectives page with automatic task linking (2026-11-17).
  - Rule-based auto-scheduling that asks "Overcommitted?" when the day is full.
    Parallel tasks share a time block and count once in the workload, and their
    timers split elapsed time (2026-11-10, 11-12).
  - Two-way calendar sync with Google, Outlook, iCloud and CalDAV; calendars can
    be marked non-blocking (2026-11-16).
  - Sunny, an AI assistant included in Pro, and Autoplan, which builds a day from
    a braindump. A hosted MCP server with OAuth; since 2026-11 any app with an
    MCP server can connect to Sunny, and assistants can edit weekly objectives.
    "Agent threads" (beta, Mac;
    formerly "Agent Delegation") links coding-agent threads to tasks.
  - December (read): Autoplan proposes a shortlist and moves overflow to later days,
    Smart sort, task multi-select, files in notes, imports from Things 3 (Mac app
    needed) and TickTick, and a native Android rebuild (4.0.0, about Dec 24).
  - Integration previews 2.0 (2026-10-30): most fields of a connected task are
    editable and sync back, but Jira
    descriptions and every GitHub field except labels stay read-only.
  - Jira status is written back when you pick one in the completion prompt. Completing
    a task does not change the GitHub issue; there is no GitLab, and tracked time is not
    sent back to the source tool.
  - Planned versus actual time by month and CSV export (2026-11-30).
  - No offline mode on desktop or web; a mobile offline mode exists only when an
    organization enables it (read).
- **Akiflow:**
  - Universal inbox from Gmail, Slack and Teams.
  - Daily and weekly planning and shutdown rituals.
  - Two-way sync with Jira (title, dates, done) and GitHub (title, done; closing
    the issue), read. GitHub import filtered by label or milestone (2.85).
  - 2.85 (2026-11-05): "Lock on another calendar" copies events as Busy to up to
    four other calendars, month view on mobile, a Wear OS app, and an AI planning
    preference that connected assistants can read. 2.86 (2026-11-19): a Files
    view, Zapier triggers, more MCP tools. 2.87 (2026-12-03): tasks beside the
    calendar on tablets, drag and drop on phones. 2.88 (2026-12-17): a day preview
    that opens daily planning, calendar weather (read). An Apple Watch app shipped in
    2.83 (2026-10-08, read).
  - An MCP connector for Claude, ChatGPT and Cursor, included in paid plans.
  - Read in 2027-01: no GitLab, no per-task timer (the focus timer follows the
    first open task on Today), no Linux app.
- **Motion:**
  - Continuous AI auto-scheduling with deadline estimates and overbooking
    warnings.
  - No native developer integrations and no official MCP server; the public API
    is rate-limited.
  - Now a work-management suite: docs, chat, an AI note-taker, and on Business
    time tracking and Gantt. No public changelog (404). iOS
    2.225.0 (2026-12-10) is a bug-fix release, the first on iOS in about a year (read).
  - Users complain that the plan "keeps reshuffling itself".
- **SP better:**
  - GitLab, Gitea, Redmine, OpenProject and Azure DevOps
  - writes done state back to GitHub, which Sunsama doesn't
  - worklog upload
  - real time tracking
  - a day-by-day capacity view in the planner
  - free and offline; Linux, which Akiflow lacks (Sunsama has an AppImage, read
    2027-01)
- **They are better:**
  - two-way Outlook sync
  - Sunsama's one-key auto-scheduling, Autoplan and parallel tasks
  - email and chat as task sources (Motion: email only confirmed)
- **Sources** (2027-01; Sunsama and Akiflow changelogs, help pages and pricing, Motion pricing, App Store and integrations read; the rest snippet):
  [Sunsama changelog](https://roadmap.sunsama.com/changelog) ·
  [Sunsama download](https://www.sunsama.com/download) ·
  [Sunsama Autoplan](https://www.sunsama.com/blog/the-new-sunsama) ·
  [Akiflow Schedule Optimizer](https://product.akiflow.com/en/help/articles/3161671-schedule-optimizer) ·
  [Akiflow Meeting Assistant](https://product.akiflow.com/en/help/articles/9068850-meeting-assistant) ·
  [Motion iOS](https://apps.apple.com/us/app/motion-tasks-ai-scheduling/id1580440623) ·
  [Sunsama parallel tasks](https://sunsama.canny.io/changelog/parallel-tasks) ·
  [Sunsama weekly objectives](https://sunsama.canny.io/changelog/improved-weekly-objectives) ·
  [Sunsama pricing](https://www.sunsama.com/pricing) ·
  [Sunsama mobile settings](https://help.sunsama.com/docs/settings/mobile-settings/) ·
  [Akiflow changelog](https://product.akiflow.com/changelog) ·
  [Akiflow pricing](https://akiflow.com/pricing) ·
  [Akiflow download](https://akiflow.com/download) ·
  [Akiflow focus timer](https://product.akiflow.com/en/help/articles/0258393-focus-timer) ·
  [Akiflow GitHub](https://product.akiflow.com/en/help/articles/5162538-github) ·
  [Akiflow Jira](https://product.akiflow.com/en/help/articles/5520196-jira) ·
  [Motion pricing](https://www.usemotion.com/pricing) ·
  [Sunsama daily planning](https://help.sunsama.com/docs/daily-planning) ·
  [Sunsama auto-scheduling](https://help.sunsama.com/docs/timeboxing-auto-scheduling) ·
  [Sunsama GitHub](https://help.sunsama.com/docs/github-integration) ·
  [Akiflow rituals](https://akiflow.featurebase.app/en/help/articles/0805246-rituals) ·
  [Motion integrations](https://www.usemotion.com/help/settings/integrations/reference-integrations/native-integrations)

### Privacy-first: Tasks.org, Vikunja, Things 3

- **Tasks.org** (GPL-3.0, Android; desktop alpha since 2026-04, with Android,
  Windows, macOS and Linux builds in each release; iOS in development, no store
  listing found; latest 15.16.1 on 2027-01-01):
  - **SP better:**
    - SP has no telemetry in any build. Tasks.org's Play flavour includes Firebase
      Crashlytics and PostHog, on by default (read: `app/build.gradle.kts`,
      `Preferences.kt`); its F-Droid flavour has none. The desktop app sends
      PostHog events (app opened, task added or completed, exceptions) with an
      anonymous install ID, on by default with an opt-out (read:
      `PostHogReporting.kt`).
    - Tasks.org Cloud has no end-to-end encryption; EteSync, on the paid Supporter
      tier, does.
    - CalDAV sync costs from US$0.99/yr (name your price); Tasks.org Cloud is
      US$29.99/yr (read, 2027-01). Since 15.14
      (2026-11-13) Desktop and F-Droid users can pay by card.
  - **Tasks.org better:**
    - Its data is iCalendar, which any CalDAV client opens, with DAVx⁵ and EteSync
      support.
    - Location reminders, widgets, Wear OS, multi-level subtasks, custom filters.
    - 15.12 (2026-09-11): a desktop MCP server for AI assistants and an Android
      content provider API (read).
    - 15.15 (2026-12-20): a Kanban board on desktop, tablets and foldables. 15.16
      (2026-12-27): a new search over tasks, tags, comments and attachment names that
      ignores diacritics and can create a task from the query (read).
- **Vikunja** (AGPL-3.0, self-hosted):
  - **SP better:**
    - Vikunja is server-first. The web app has no offline mode, and no end-to-end
      encryption is documented.
    - Time tracking is Pro only, self-hosted only, and Pro is a
      private beta behind a waitlist (read, 2027-01), from €70/yr for up to 5 users;
      billing has not started.
    - There is no official iOS app yet. The replacement Android app has been in open
      beta since 2026-12 (read): it works offline and has widgets and reminders, but
      still needs a Vikunja server.
  - **Vikunja better:**
    - Multi-user self-hosting with a CalDAV endpoint.
    - Full ZIP export including attachments, and a generic CSV importer.
    - 2.7.0 (2026-10-02, read) added a built-in MCP server with read-only tokens.
      2.8.0 (2026-11-05, read) added a 30-day trash with restore and fixed 19
      security issues. 2.9.0 (2026-12-18, read) added bulk editing and a rewritten
      CalDAV server, and fixed 26 security issues.
- **Things 3:** Apple only; syncing needs a free Things Cloud account. The vendor
  page (read) lists encryption in transit and at rest and does not mention
  end-to-end encryption. There is no full export command;
  Mac 3.26 can copy items as JSON, and the vendor documents a raw
  SQLite database copy, print to PDF on Mac, AppleScript and Shortcuts (read). It
  is better on native polish: 3.25 (2026-10-21) added the iPhone Duo layout,
  windows and keyboard shortcuts; Mac 3.25 (2026-11-24) added touch gestures for
  touchscreen Macs. 3.26 (2026-12-22, read) added an official MCP beta, off by
  default: the local Mac server reads and edits everything, while the cloud server
  can add items but not read existing ones. Mac is US$49.99, iPad US$19.99, iPhone
  and Watch US$9.99 (read).
- **Ideas worth checking against the principles:**
  - DAVx⁵ through Android's tasks provider, as Tasks.org does. This is a narrower
    route to #2719 than full two-way CalDAV.
  - A "what syncs on each backend" table in the docs.
  - An Exodus Privacy report for each SP build, as proof that there are no
    trackers.
- **Sources** (2027-01, read unless marked):

  [Tasks.org changelog](https://github.com/tasks/tasks/blob/main/CHANGELOG.md) ·
  [Tasks.org releases](https://github.com/tasks/tasks/releases) ·
  [Tasks.org pricing](https://tasks.org/pricing) ·
  [Tasks.org desktop telemetry](https://github.com/tasks/tasks/blob/main/desktopApp/src/desktopMain/kotlin/org/tasks/analytics/PostHogReporting.kt) ·
  [F-Droid](https://f-droid.org/en/packages/org.tasks/) ·
  [Vikunja 2.8.0](https://vikunja.io/changelog/vikunja-2.8.0-was-released/) ·
  [Vikunja 2.9.0](https://vikunja.io/changelog/vikunja-2.9.0-was-released/) ·
  [Vikunja mobile app](https://vikunja.io/help/mobile/) ·
  [Vikunja Pro](https://vikunja.io/pro) ·
  [Vikunja pricing](https://vikunja.io/pricing) ·
  [Things release notes](https://culturedcode.com/things/support/articles/2409121/) ·
  [Things Mac release notes](https://culturedcode.com/things/support/articles/1100684/) ·
  [Things export](https://culturedcode.com/things/support/articles/2982272/) ·
  [Things MCP](https://culturedcode.com/things/support/articles/8842121/) ·
  [Tasks.org sync](https://github.com/tasks/docs/blob/main/docs/sync.md) ·
  [Tasks.org build](https://github.com/tasks/tasks/blob/main/app/build.gradle.kts) ·
  [Exodus](https://reports.exodus-privacy.eu.org/en/reports/search/org.tasks/)
  (snippet; unreadable in 2026-11 and 2026-12, not tried in 2027-01) ·
  [Vikunja import and export](https://github.com/go-vikunja/website/blob/main/src/content/help/import-and-export.mdx) ·
  [Things Cloud](https://culturedcode.com/things/support/articles/2803586/)

## Gaps

Gaps where SP misses its group's bar, in the order the 2026-10 comparison ranked
them; the last three rows were added in review, unranked. Rows whose gap a release
closed are removed: Android app-icon shortcuts, priority in the add-task syntax
and dates in the user's language (v19.3.0); adding a task from the Android
widget, weekly planning and review, and saved filters (v20.0.0); the iOS home-screen
widget (v20.3.0). The Capture,
Platforms and Organization verdicts stand for the remaining gaps. A row is a
prompt, not a plan: it still has to pass
[Does it earn its place?](../feature-review-guide.md#does-it-earn-its-place).
Status values are defined in [README.md](README.md#monthly-refresh) (step 4).

| Gap                                                          | #   | Who has it                                            | Issue                                                          | Status (2027-01)                                                                                 |
| ------------------------------------------------------------ | --- | ----------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Sync trust: data-loss reports, whole-dataset conflict dialog | 18  | TickTick, Todoist                                     | #10393 (#11184, #11344 closed); open report #11049             | Partly released v21.0.0 (#10847, #10855, #11330, #11171, #11380, #11884, #11726, #12699, #12739) |
| Multiple reminders per task                                  | 6   | TickTick, Todoist                                     | #4331                                                          | —                                                                                                |
| Two-way Outlook sync; creating CalDAV tasks                  | 4   | Todoist, planners (Outlook); Tasks.org (CalDAV tasks) | #3938, #2719 (#5001 closed as covered by the calendar plugins) | Partly released v21.0.0 (#10991, #10989, #12721, #12797: CalDAV tasks)                           |
| Mobile UI refresh                                            | 17  | TickTick, Todoist                                     | #9225, #7637 (#4864 closed as not planned)                     | Partly released v21.0.0 (#10975, #10990, #10992, #11640, #11452, #12286, #12345, #12859)         |
| Start and end times per entry, timesheet editing             | 7   | Toggl Track, Clockify                                 | #7888, #7890 (#6378 closed)                                    | Partly released v21.0.0 (#11181, #12781: opt-in CalDAV and Google Calendar event log)            |
| Subtasks deeper than three levels                            | 2   | TickTick, Todoist, Tasks.org                          | #2657 (open)                                                   | Partly released v21.0.0 (#12576: three levels; deeper stays out of the core)                     |
| Quick add from a notification                                | 1   | To Do List                                            | none                                                           | —                                                                                                |
| Voice capture                                                | 1   | TickTick, Todoist, To Do List                         | #4856 (declined 2026-12-18)                                    | —                                                                                                |
| Location reminders                                           | 6   | TickTick, Todoist, Tasks.org                          | #5336                                                          | Proposal ([plan](../long-term-plans/location-based-reminders.md))                                |
| Watch apps                                                   | 16  | TickTick, Todoist, Tasks.org, Akiflow, Toggl Track    | #9520, #10356, #8221                                           | —                                                                                                |
| First run: time to first task, learning curve                | 23  | TickTick, Todoist, To Do List                         | #8824                                                          | Partly released v21.0.0 (#10913, #11315, #12051, #12764, #12752, #12757)                         |
| Focus: strict mode, focus across devices                     | 8   | TickTick                                              | none                                                           | —                                                                                                |

## Speed benchmark

Not measured yet. The jobs are defined in [README.md](README.md#speed-benchmark).

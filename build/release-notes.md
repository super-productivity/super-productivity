For all current downloads, package links, and platform-specific notes: [see the docs](https://super-productivity.com/docs/how-to/downloads-and-install/).

## Super Productivity 20.4.0

### Tasks and time tracking

- Pause recurring tasks until a date you choose. Recurring tasks also have their own context menu. (#12394, #12566)
- Search opens in a panel over your current view. (#12393)
- Task details now show the parent task directly below the title.
- Track streaks for habits you want to avoid. (#12078)
- The app asks before you take over a timer running on another device. (#12323)
- History now uses a single column. Your daily summary links to the week in History. (#12463, #12458)

### Mobile

- On Android, alarm-style reminders keep ringing until you respond. The widget can show overdue tasks or tasks with a specific tag. (#12547, #12443)
- On iOS, tap the status bar to scroll to the top. The widget and launch screen now support dark mode. (#12345)
- On phones, Search, Help and Settings stay pinned in the navigation drawer. (#12456)

### Languages and integrations

- Use Super Productivity in Hebrew with a right-to-left layout. (#11087)
- Microsoft To Do imports now include upcoming reminders. GitLab issue descriptions appear in task notes. (#12386, #12397)
- Find Daily Report and Vikunja in the community plugin catalog. (#12331, #10583)

### Self-hosting

- Set up SuperSync with one Compose file and automatically generated secrets. SMTP is optional. (#12466, #12467)
- You can use your own reverse proxy, serve the web app at `/app/` and host Plainspace alongside SuperSync. (#12473, #12470, #12567)

### Fixes and performance

- Fixed sync issues that could undo task completion or overwrite tracked time and note edits. (#12372, #12309)
- Overnight calendar events now show the correct duration on each day. (#12388)
- Fixed ISO 8601 formatting for compact task dates and device last-seen timestamps. (#11448, #11543)
- The app starts faster. (#12334)

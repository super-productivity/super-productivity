# Sync-MD Plugin v2.0.0

A SuperProductivity plugin that enables bidirectional synchronization between markdown files and project tasks.

## Features

- **Bidirectional Sync**: Keep markdown files and SuperProductivity tasks in sync
- **Batch API Integration**: Efficient bulk operations for better performance
- **Smart Debouncing**: 10-second delays prevent conflicts during active editing
- **Real-time Monitoring**: File system watching with automatic sync triggers
- **Task Hierarchy**: Preserves parent-child relationships in markdown
- **Modern Architecture**: Built with Solid.js UI and modular TypeScript

## Quick Start

```bash
# Install dependencies
npm install

# Development mode with hot reload
npm run dev:watch

# Build for production
npm run build

# Package as plugin
npm run package
```

## Architecture

### Core Components

- `src/fileWatcherBatch.ts` - Main sync engine with batch API support
- `src/background.ts` - Plugin lifecycle and message handling
- `src/App.tsx` - Solid.js UI for configuration
- `src/utils/` - Reusable utilities (parser, debouncer, file ops)

### Build System

- `build-proper.js` - Main build script
- `build-plugin.js` - Package as distributable ZIP
- `watch-and-build.js` - Development with auto-rebuild

## Configuration

```typescript
{
  projectId: "project-uuid",
  filePath: "/path/to/tasks.md",
  syncDirection: "fileToProject" | "projectToFile" | "bidirectional"
}
```

## Markdown Format

```markdown
- [ ] Parent task
  - [x] <!-- sp:task-id --> Completed subtask
  - [ ] Pending subtask
```

Tasks are linked using HTML comments containing unique IDs. The plugin adds missing
IDs to the file right after the first import. Keep them when you edit a row: a row
that is renamed and has no ID becomes a new task. A comment with several words is
not an ID and stays part of the title. A comment with one word counts as an ID and is
replaced if no task has it; the row is then matched by its title.

A sync changes only the rows and notes of tasks that changed. Headings, paragraphs and
blank lines above, between and below the tasks stay where they are and are not imported.
A task added in the app is written directly below the task before it, or above the first
task. All rows and notes are rewritten with the same indentation only if the file could
not be read back correctly otherwise, for example because it mixes different ones.

The plugin remembers the file and the tasks as they were at the last sync, to tell which
side changed. This record stays on the device. Changes on both sides are merged:

- If the same field of a task changed on both sides, the file wins.
- A task is only deleted if its row was removed from the file and the task has not
  changed in the app since. You can restore it from the app's History → Recently deleted
  for 30 days, where a subtask becomes a task of its own. If only one task was deleted,
  the app usually shows an Undo button as well.
- With some providers (Google Calendar, CalDAV, Plainspace and any other from a plugin that
  you added), the app may also delete the calendar event or issue of a deleted task. Such a
  task can only be deleted in the app. If you remove its row, it is added again, along with
  the rows of its subtasks. A subtask like this is still deleted together with its parent;
  the event or issue stays.
- The row of a task that was deleted, archived or moved to another project in the app is
  removed from the file, unless the row was edited since. This also applies to tasks that
  are missing after restoring an older backup.
- If the whole app has no tasks when it starts, not even archived ones, the file is
  imported again instead of being emptied, as the app may have lost its data.
- A file without any task row deletes nothing: the rows are added again below its text.
  To delete the last task, delete it in the app.
- A completely empty file is ignored, and filled again at the next change in the app.
- Without a record (first start, after an update from an older version, or with another
  file or project), nothing is deleted: the tasks of both sides are kept. If the title,
  done state or notes of a task differ, the file wins.

Avoid sharing the file itself between devices that also sync the app, for example with
Dropbox: if the file arrives before the app's own sync, new rows create duplicate tasks,
and tasks whose rows were removed on the other device are deleted. Connect a separate
file on each device instead.

Tasks in the project's backlog are not written to the file, and a sync does not delete
them. The row of a task moved to the backlog is removed by the next sync. A new row
with the title of a backlog task creates a new task.

Indent text below a task to make it a note of that task. Between two tasks, plain text
directly below a task, without a blank line, is a note as well. Headings, list items,
quotes, code blocks, HTML and dividers (`---`) are not.

Older versions turned all text between tasks into notes. To move such text out of the
notes again, remove its indentation in the file and leave a blank line above it. If it
isn't indented there, delete it from the notes in the app; it stays in the file. If other
devices use the same file, update the app on all of them: versions up to 20.4 still turn
such text into notes, without its first characters.

Notes of a parent task are written directly below it, before its subtasks. Indented text
below a subtask belongs to the subtask if it is indented deeper than the subtask's own
row, and to the parent otherwise.

Checkboxes in notes are indented one level deeper than subtasks. Indent a new subtask like
the others in the file, or by two spaces if there are none yet. A tab instead of the
spaces works as well. If the row is deeper, it is read as part of the notes. So are new
rows below a task if the whole list is indented: start top-level tasks at the beginning of
the line.

A checkbox row with a title also counts as a task in the middle of your own text. If it is
indented there, for example below a list item, it becomes a subtask of the last task that
is not indented, or a task of its own if there is none above. Only what is indented deeper
than such a row belongs to its notes.

A checkbox without a title is not imported. If no task row is left, rows added later appear
below the text. If you give a task another kind of checkbox, such as `- [-]` or `- [/]`,
the next sync changes it back and removes text that was added below it meanwhile.

## Testing

```bash
# Run all tests
npm test

# Watch mode
npm run test:watch

# Coverage report
npm run test:coverage
```

## Cleanup

To remove old/unnecessary files after updating:

```bash
chmod +x cleanup.sh
./cleanup.sh
```

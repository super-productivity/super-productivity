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

A change to a task in the app, or a new row in the file, rewrites the task list in
the format above: headings between tasks become notes of the task above, and blank
lines between tasks and tasks without a title are removed. Blank lines inside notes
stay.

Tasks in the project's backlog are not written to the file, and a sync does not delete
them. The row of a task moved to the backlog is removed by the next sync. A new row
with the title of a backlog task creates a new task. In a project with a backlog, the
app shows its "Updated project settings" message when it imports a change from the file.

Text before the first task (header) and unindented text after the last task
(footer) stays in the file and is not imported. Indent text below a task to make
it a note of that task.

Notes of a parent task are written directly below it, before its subtasks. Text
below a subtask belongs to its parent if it is indented, but no deeper than the
subtask's own row. All other text up to the next task belongs to the subtask.

Checkboxes in notes are indented by four spaces or more. Indent new subtasks by two
spaces: with four, a row below a task that has a checklist in its notes, or in a file
that already has subtasks with two, is read as part of the notes.

A checkbox row with a title always counts as a task, also in the footer: the text
between it and the task above then becomes notes of that task. Add new tasks above
the footer. If all tasks are removed, the footer can't be told apart from the
header, so tasks added later appear below it.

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

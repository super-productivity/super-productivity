# sync.md

A Super Productivity plugin that keeps one markdown file, such as an Obsidian note, and the
tasks of one project in sync. It reads and writes the file directly, so it only works in the
desktop app.

## Use

Enable the plugin, open **sync.md** in the side menu, enter the full path of the file, choose a
project and select **Save & Sync**. **Stop syncing** pauses the sync: the file and the tasks stay
as they are. **Save & Sync** starts it again and picks up what was changed on both sides.

## What the file looks like

```markdown
# House

Any other text stays as it is.

- [ ] <!--id--> Order tiles
  Notes of the task, indented below it.
  - [x] <!--id--> Measure the kitchen
```

- New rows need no ID. The plugin adds the comment once the task exists. It takes the place of
  another comment without spaces at the start of the row, such as `<!--todo-->`.
- Subtasks and notes are indented by at least two spaces or a tab. Indenting a row below another task
  makes it a subtask, and moving it back to the start of the line makes it a main task again. Notes
  added in the app come below the subtasks.
- A subtask can't have subtasks: rows below it, such as a checklist, are part of its notes. If a task
  with subtasks becomes a subtask itself, its subtasks turn into main tasks in the app. They are
  synced again once their rows are moved out of the notes.
- Rows it can't read, such as `- [-]`, stay in the file and leave their task alone. Checkboxes in
  fenced code are ignored, but not those in `%%` or HTML comments.

## How changes are combined

The plugin remembers the file as it was after the last sync. That tells it which side a change came
from, so edits on both sides are kept. If the same title, tick, or notes were changed on both sides,
the file wins.

- Removing a row deletes its task, also when the row moves to another file. A row that is cut and
  pasted back only after the next sync, about ten seconds later, becomes a new task. Deleted tasks
  can be restored for 30 days from **History → Recently deleted**.
- An older version of the file, such as a restored backup, or another text with task rows counts as an
  edit: tasks that have no row in it are deleted.
- An emptied file deletes nothing; the rows are written back. A missing file isn't created again
  until the settings are saved.
- A project without any task leaves the file as it is. The old rows go once it has a task again.
- Deleting or archiving a task in the app removes its row and everything indented below it.
  **Finish day** archives completed tasks.
- When a file is first linked, a row without an ID belongs to the task with the same title. The
  plugin can't tell yet which side was changed, so a tick on either side counts, the file's titles
  win, and if notes differ, both texts are kept. Tasks without a row are added to the file.
- The same goes for a file that was renamed or moved, and for the first sync after an update from a
  version that didn't remember the file.
- If you choose another project for a file, its rows become new tasks there. The tasks in the old
  project stay.
- Rows stay below their heading, so their order can differ from the order in the app.
- Tasks in the backlog are left out.

## Limits

- Some changes reach the file only with the next change, when you leave the app's window, or when the
  app starts: archived and restored tasks, main tasks that become subtasks in the app or the other
  way round, and changes from another device.
- Sync a file on one computer only. If two computers share it, new rows can become two tasks, and an
  older copy of the file deletes tasks that have no row in it.
- A task that is ticked in the file gets no completion date. The daily summary lists it only if time
  was tracked on it or it was due that day.
- The file has to be saved as UTF-8. If only some of its lines have Windows line endings, the next
  change gives them to all lines.

## Development

Run the scripts from the repository root:

```bash
npm --prefix packages/plugin-dev/sync-md test
npm --prefix packages/plugin-dev/sync-md run build
```

| File                                              | Task                                               |
| ------------------------------------------------- | -------------------------------------------------- |
| `src/background/sync/sync-manager.ts`             | Decides when to sync, one sync at a time           |
| `src/background/sync/markdown-parser.ts`          | Reads the structure of the file                    |
| `src/background/sync/merge-tasks.ts`              | Combines the file, the last synced file, and tasks |
| `src/background/sync/generate-task-operations.ts` | Turns the result into changes for the app          |
| `src/background/sync/update-markdown.ts`          | Changes only the task lines of the file            |
| `src/ui/index.html`                               | The settings page                                  |

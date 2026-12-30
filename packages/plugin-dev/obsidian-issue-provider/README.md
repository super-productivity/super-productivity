# Obsidian Vault

A Super Productivity plugin that brings marked tasks from the notes of an Obsidian vault into the
app, and writes the tick and the time spent back to their line. It reads and writes the notes
directly: Obsidian can be closed and needs no plugin for it. It only works in the desktop app.

This line, in any note, becomes a task with a deadline:

```markdown
- [ ] Draft proposal #sp 📅 2026-12-30
```

Once you have worked on it for an hour and a half and finished it in the app, the note says:

```markdown
- [x] Draft proposal [spent:: 1h 30m] %%sp-4k2m9x7q%% #sp 📅 2026-12-30 ✅ 2026-12-23
```

## Set up

The plugin changes lines in your notes, and so far it has only been tested on Linux. Try it with a
copy of your vault first.

1. Get `plugin.zip`. Until there is a download, create it as described under
   [Development](#development).
2. Open **Settings → Plugins → Community**, select **Install from file** and choose the zip file.
3. Switch the plugin on. The app asks whether it may run code on your computer, which it needs to
   read and write the notes. Choose **Allow**.
4. Select **Set up in Issue Provider Panel**, then **Obsidian Vault**. Enter the folder of your
   vault and select **Test Connection**.
5. To have new tasks come in by themselves, open **Advanced Config** and choose a **Default Super
   Productivity Project**. Set **Polling trigger** to **Always (in background)**, or they only come
   in while that project is open.

Changes in the notes arrive within about a minute, new tasks within about two. New tasks go to the
project's backlog if it has one, otherwise to its task list.

To choose the tasks yourself, leave out step 5 and search for them in the same panel. A task you add
there is planned for today, unless the note has a day for it.

## Which tasks

- Open tasks with the tag `#sp`, anywhere in the line. You can enter another tag, or `*` for every
  open task in the folder.
- Marked tasks below a marked task become its subtasks. Deeper ones become subtasks of the same main
  task.
- Left out: code (fenced or indented), comment blocks, properties, hidden folders, symbolic links,
  Obsidian's **Excluded files**, the template folders of Obsidian and Templater, conflict copies from
  a sync tool, and lines that belong to sync.md or another plugin for Super Productivity.
- For another project, add **Obsidian Vault** once more with another folder. The folders must not
  overlap.

## What is kept in sync

|             | In the note                        | Note → app                    | App → note                |
| ----------- | ---------------------------------- | ----------------------------- | ------------------------- |
| Title       | the text                           | yes                           | no                        |
| Tick        | `[x]`                              | yes                           | yes                       |
| Planned day | `⏳ 2026-12-28`, `[scheduled:: …]` | yes                           | no                        |
| Deadline    | `📅 2026-12-30`, `[due:: …]`       | yes                           | no                        |
| Tags        | `#errand`                          | if the app has a tag named so | no                        |
| Time spent  | `[spent:: 1h 30m]`                 | no                            | once the task is finished |

- The app applies its short syntax, such as `@tomorrow` or `30m`, to the title of a new task. The
  note keeps its text, and a title that you change there later is taken as it is.
- A title, planned day or deadline that you change in the app stays there, and the note keeps its
  own. The task only gets a new one from the note when you change it there.
- Time spent is written together with the tick. If you correct it later, that follows within about a
  minute, or when the task goes to the archive. It replaces the time in a `[spent:: …]` that is
  already there.
- If you change the tags in the note, the task gets exactly these. A tag that you have added only in
  the app is gone then.
- The done date `✅` is added if the Obsidian Tasks plugin is installed and adds it as well.
- Only the line of the task is changed, and only once the note has been left alone for a minute, or
  for five seconds while you are in Super Productivity. A new task arrives at that time, too, as it
  gets its ID then.
- A repeating task (`🔁`) can only be ticked in Obsidian, because Obsidian Tasks then adds the next
  one. The app tells you so if you tick it there.
- A task marked as won't do stays open in the note.

## The ID in the line

Each task gets a short ID in front of its tag, such as `%%sp-4k2m9x7q%%`. The plugin finds the task
by it when you edit the line or move it to another note of the folder, so leave it there. It is a
comment: Obsidian shows it in grey while you edit the note, and hides it in the reading view.

- The link in the app opens the note. It opens the line itself if you have given that a block ID,
  such as `^proposal`.
- A copy of the line in another note stays the same task, such as when an open task is carried over
  to the next daily note. Remove the ID from the copy to make it a task of its own.
- A task you delete in the app loses its tag and ID in the note, but the line stays. With `*`, the
  line gets the comment `%%no-sp%%` instead, which keeps it out of the app.
- If you remove the tag or the line, or move the note out of the folder, the task stays in the app
  but doesn't follow the note any more. The same goes for a move to the folder of another **Obsidian
  Vault**.
- A task that is archived in the app doesn't come back by itself if you open it again in the note.
  Search for it in the Issue Provider Panel to get it back.

## Limits

- On the phone and in the browser you can work on the tasks, but only the desktop app reads and
  writes the notes. A tick made on the phone reaches the note once the desktop app is running, unless
  the task was archived before that.
- If you delete a task on the phone, just before you quit the app or while the folder can't be
  reached, its line stays as it is. The task doesn't come back, except once if it was the only one
  from your notes.
- A task that the app has lost, such as when you restore an older backup, looks like a deleted one
  and doesn't come back by itself. Search for it in the Issue Provider Panel to get it back.
- While your computer is offline, the app doesn't check the notes. A tick in the app still goes there.
- If you switch off **Poll imported for changes and notify**, changes in the notes don't arrive by
  themselves any more. Then only a tick that you make in the desktop app is sure to reach the note.
- If you add a task by search while you are still typing in its line, you may get it twice.
- If the plugin changes a note at the very moment when Obsidian saves it, what you have typed in the
  last two seconds can get lost, as with any other program that changes an open note. The time it
  waits makes that rare.
- If the computer crashes at the very moment when a note is written, the end of that note can be
  missing. Keep a backup of your vault.
- If several computers use the vault, let only one of them bring in new tasks by itself, or you may
  get them twice. Enter the folder as `~/Documents/Vault` if your user name differs between them.
- Notes in iCloud, OneDrive or another cloud folder have to be kept on the computer.
- The Flathub version may read your home folder but not change it. To allow that for the vault, run
  `flatpak override --user --filesystem=<vault folder> com.super_productivity.SuperProductivity` and
  start the app again. The version from the Mac App Store can't open the folder at all.

If nothing arrives, select **Test Connection** in the settings of the provider. It says what is
wrong with the folder.

## Development

Run the scripts from the repository root:

```bash
npm --prefix packages/plugin-dev/obsidian-issue-provider test
npm --prefix packages/plugin-dev/obsidian-issue-provider run typecheck
npm --prefix packages/plugin-dev/obsidian-issue-provider run package # creates plugin.zip
```

| File                    | Task                                                      |
| ----------------------- | --------------------------------------------------------- |
| `src/plugin.ts`         | Connects the vault to the app                             |
| `src/vault-sync.ts`     | Decides what is imported and what is written back         |
| `src/vault.ts`          | Knows all notes and tasks of the vault, changes a note    |
| `src/note.ts`           | Finds the tasks of a note, their IDs and subtasks         |
| `src/list-items.ts`     | Finds the list items of a note, as Obsidian does          |
| `src/task-line.ts`      | Takes a task line apart and puts it together again        |
| `src/task-fields.ts`    | Reads the dates, writes the tick and the time spent       |
| `src/task-text.ts`      | Reads the title and the tags                              |
| `src/task-id.ts`        | Reads and writes the ID                                   |
| `src/issue.ts`          | Turns a line into what the app shows                      |
| `src/app-task.ts`       | Turns the state of the app's task into a line             |
| `src/vault-settings.ts` | Reads Obsidian's settings                                 |
| `src/vault-scripts.ts`  | The code that runs in the desktop app to get to the files |

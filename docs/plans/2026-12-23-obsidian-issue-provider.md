# Tasks from an Obsidian vault

Status: built, not published, 2026-12-28. An optional desktop plugin, a separate download
that isn't bundled.

## Problem

People keep tasks inside their notes and track them in Super Productivity (SP). Today
they copy them by hand, or give up one file to sync.md. They ask for two things
([#2330](https://github.com/super-productivity/super-productivity/discussions/2330)):
marked tasks from any note show up in SP, and the check and the time spent end up on the
line in the note.

## Does it earn its place?

- **Demand:** #2330 is the discussion with the most votes (55, checked 2026-12); also
  #6054 and #8028. Five Obsidian plugins for SP have 3,858 downloads together.
- **Leaner alternative:** import only, and write nothing but an ID. Rejected: the check and
  the time in the note are what the discussion asks for, and they add one file
  (`vault-sync.ts`).
- **No cost for everyone else:** no change to the app, no new synced field, not bundled. It
  is bundled only if people use it.

## Prior art (checked 2026-12)

| App                                                                                         | Which tasks                                           | ID in the note                                         | Written back                       |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------ | ---------------------------------- |
| [Morgen](https://www.morgen.so/guides/integrate-and-time-block-tasks-from-obsidian)         | all, filter by note property, skips "Excluded files"  | `🆔`, needs the Obsidian Tasks plugin, asks beforehand | check, done date, next occurrence  |
| [Ultimate Todoist Sync](https://github.com/HeroBlackInk/ultimate-todoist-sync-for-obsidian) | `#todoist`, or the whole vault                        | `%%[todoist_id:: …]%%`                                 | check, text, dates                 |
| [TickTickSync](https://thesamim.github.io/TickTickSync/task-format/)                        | `#ticktick`                                           | `%%[ticktick_id:: …]%%`                                | check, text, dates; keeps the rest |
| [Rollover Daily Todos](https://github.com/lumoe/obsidian-rollover-daily-todos)              | open tasks of the last daily note are copied to today | none, copies an ID along                               | leaves the old line by default     |

**Take:** a tag as the default and `*` for everything (both wishes in #2330), "Excluded
files" and template folders are skipped, both date formats are read, unknown fields stay
as they are, IDs are comments, a click opens the note.

**Deliberately don't:** need another Obsidian plugin (Morgen), add the tag to every task
(Todoist), create the next occurrence of a repeating task (only Obsidian Tasks knows its
rules), write changed dates into the note (nobody in #2330 asks for it, and it would need an SP
version after 20.4.0), show a status line or a counter.

## Design

1. **Two settings:** the vault folder (or a folder inside it) and the tag. Empty means
   `#sp`, `*` means every open task in the folder. A folder that belongs to no vault is
   refused, so that a mistyped path never gets IDs into other files.
2. **ID:** a comment in front of the tags and dates at the end of the line, `%%sp-` and 8
   characters. It is computed from note, title and time of change, so two computers with the
   same vault write the same one. An ID that got lost, or came along with another line, is
   put right by the title at the last look. A block ID of the user stays as it is: the link
   in SP then opens the line, otherwise the note.
3. **What is imported:** open, marked lines without an ID of ours. A line with one was
   imported before: if SP doesn't know it, the task was deleted, or another computer has just
   imported it. The first import takes all. A line whose task came from another provider's
   folder brings no second one. A task added by hand is planned for today unless the note
   has a day, as with every other provider; an imported one stays unplanned.
4. **Never imported:** code, comments and front matter, where Obsidian sees no tasks either
   (what counts as a list item follows Obsidian, measured with 1.16); the second version of a
   note that a sync tool keeps after a conflict; lines of other SP plugins (sync.md would
   write the new task into its file, which would be imported again, and so on).
5. **From the note to SP:** title, check, `⏳` as planned day, `📅` as deadline, tags that
   exist in SP. The title of a new task goes through SP's short syntax, as with nearly every
   other provider. `lastUpdated` holds the note's time of change and a checksum of the line, so
   an outdated copy of the vault on a second computer can't undo what is newer.
6. **From SP to the note:** the check at once. Each poll, and each move to the archive, also
   compares: if the line is as it was at the last sync, SP's state is written into it. That
   repairs a failed write and brings a check from the phone into the note. Time spent is
   written once the task is done, as `[spent:: 1h 30m]`, in place of an earlier entry in any
   usual spelling (`90 min`, `1.5h`). All of this needs the direction "both" for the check.
   The move to the archive is the last chance, as polls leave out what is in there: a note in
   use gets a second try after 5 seconds. The plugin hears of it from the action hook, as new
   installs have "Finish day" switched off. If the day is finished, that hook comes first: SP
   waits for it and may quit right after archiving. Both serve the vaults that the last polls
   have asked for, so that a provider that was switched off writes nothing any more; offline,
   where SP doesn't poll, they serve each vault used since the start.
7. **A write changes that one line only,** and only if the note is still as it was read and
   nobody has changed it for a minute, or for 5 seconds while SP has the focus. If it fails
   halfway, such as with a full disk, the old text is put back. What the user has just done
   is tried once more after 5 seconds, everything else with the next poll.
8. **Repeating tasks** are not checked from SP: the next one would not be created. SP says so.
9. **Deleting a task in SP** takes the tag and the ID off its line, its subtasks' lines and
   their copies; the lines stay. With `*` they get `%%no-sp%%`, or they would come back. If a
   note is in use, the next poll or move to the archive does it; until then these lines are not
   imported.
10. **No vault on this device:** nothing happens there, and no error is shown.

## While the note is open in Obsidian

Obsidian saves 2 seconds after the first key that was pressed, and takes over what another
program has written, unless it has unsaved text itself. Measured with the real Obsidian
1.16.2 and writes at set times around the first key:

- **Enter at the end of the task line** took a block ID at the end along to the next line: two
  tasks in 30 of 30 tries with a write 0.4 to 1.7 seconds after the first key. So the ID is a
  comment and stands in front of the tag; a block ID only works at the very end. With `*` the
  comment can be at the end as well, there the title at the last look puts it right. No task
  was doubled in 88 tries.
- **A write at the moment of saving** (about 20 ms with one open note): the text typed since
  the last saving is lost, as with any other program that writes to an open note. The waiting
  time in 7 makes it rare: someone has to start typing after a minute's pause, and SP has to
  write exactly 2 seconds later.
- **Obsidian saves right after a write** (about 30 ms) and overwrites the ID or the check. The
  next poll writes it again.

Rejected: matching lines by their position (wrong as soon as a line is added above), writing
only while SP has the focus (tasks would only arrive after opening SP), a copy that is
renamed (the note would lose its creation date, and it doesn't help with an open note).

## Steps

| Step                                                                   | Verify                                                                                      |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1. Read and change one line                                            | tests with literal lines in both date formats                                               |
| 2. Find the tasks of a note (code, front matter, parents, copies, IDs) | tests with whole notes; the same tasks as Obsidian in the 93 sample notes of Obsidian Tasks |
| 3. List, read and write notes                                          | tests run the real scripts on temporary folders, once also with simulated Windows paths     |
| 4. Compare and write back                                              | tests per case, each also with an outdated copy on a second computer                        |
| 5. Connect it to SP                                                    | tests on the provider; then the real app: import, check both ways, link                     |
| 5b. A note that is open in Obsidian                                    | the real Obsidian with real key presses while the plugin writes                             |
| 6. README and download                                                 | set up in the real app from the packed file, following the README                           |

## Risks

1. **Damaged notes** (unlikely, bad): one line per write, refused if the note changed;
   random notes must stay the same outside their task lines. A crash or a power cut in the
   moment of writing can still cut the note off, as with Obsidian's own saving.
2. **Endless import** together with other plugins (unlikely, bad): see 4 above, tested.
3. **Copied lines** keep their ID, so a copy in another note isn't a new task (sometimes,
   mild): needed for daily notes that carry tasks over; the README says so.

## Known gaps

- Someone adds a task by search and goes on typing in its line before the ID is written: the
  line can become a second task. The planned ID depends on the text.
- The only task of a vault, deleted on the phone or while the vault can't be reached, comes
  back once: SP then looks like a new one. Remembering the first import would leave a provider
  that is set up again empty.
- SP has lost a task: an older backup was restored, or SP was closed between writing the ID and
  adding the task. Its line looks like that of a deleted task, so it only comes back by search.
- A note is still in use 5 seconds after its task was moved to the archive: a check or time that
  isn't in the note by then doesn't get there.
- A check from the phone was written because another task was moved to the archive, and is taken
  back in the note before the next poll: it is written once more.
- Not run on a real Windows or macOS machine yet. Drives, network shares, `~\` and locked files
  were only simulated.
- With the cursor at the end of the line while SP adds the `✅` of Obsidian Tasks there, Enter takes
  it along to the next line. It is visible at the cursor.
- With **Poll imported for changes and notify** switched off, only a check made in the desktop app
  is sure to reach the note: not one from the phone, and no time that is corrected after the check.
- With `*`, SP is started again between writing an ID and the Enter key that takes it along: the
  next line takes over the task, the first one comes in as a new one.
- A title is changed in the 30 ms when Obsidian overwrites a new ID: the task comes in twice.
- Some layouts are read differently from Obsidian (found with random notes; in the 93 sample
  notes only the first one occurs):
  - Missed: two list marks in a row (`1. 1. [ ] Task`), a tab instead of the space after a
    list mark and the subtasks below it, a list that is indented by 3 spaces and goes on
    with 4 or a tab, quotes that are indented by 4 or more, a subtask below a quote that
    interrupts its list.
  - Read although they are no tasks: lines in HTML blocks and formulas, 5 spaces after the
    list mark, a list that starts with another number than 1 right below text.
  - A task in a quote inside a list item is a subtask here, on purpose.

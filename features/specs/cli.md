# CLI feature specification — draft 0.1

This captures the decisions settled so far and starts the design work. It specifies the intended interface, not an implementation. The target is a first-party, headless CLI for Super Productivity, with feature parity for data and core workflows. The existing local API can inform integration, but it is not assumed to satisfy the headless goal.

## Principles

 - Keep the CLI’s data and behavior consistent with the app.
 - Use resource-first commands: sp task …, sp timer …, sp backup ….
 - Show readable terminal output by default; provide --json for scripting and jq.
 - Use stable task IDs in output and accept IDs for unambiguous targeting.
 - Never guess between multiple matching tasks.
 - Keep issue-provider operations deferred; preserve the distinction between app tasks and linked external issues.

## Command shape
```sh
sp task list [--today | --project <ProjectName>] [--json]
sp task show <task-id | title>
sp task add "<task description>" [--project <ProjectName>]
sp task create "<task description>" [--project <ProjectName>]
sp task edit <task-id> [options]
sp task complete <task-id | title> [--yes]
sp task delete <task-id | title> [--yes]

sp timer start <task-id | title>
sp timer stop
sp timer status

sp backup create
sp backup list
sp backup restore <backup-id> [--yes]

sp sync

sp version
sp help

# Additional more direct with long and short flags

sp [FLAGS] [command|"task"|<task-id>] [sub-command|command-specific-flags]

# examples
sp "Call Anna +ProjectName @tomorrow 3pm 5m" -s # "adds to Project otherwise to Today and starts timer"
sp -s  # "start/stop toggles timer"
sp --status # sp -st # "timer status and current task if not the next task if exists"
sp --work # sp -w  # "work in the last focused task"
sp --start # -s toggles timer status
sp --stop # -s toggles timer status
sp --complete <tasks-id> # sp -c <task-id> # "toggle task completion could be also -d for "done" and `sp -D <task-id | title>` to delete"
sp --delete <task-id> # sp -d <task-id>
sp --help # sp -h
sp --version # sp -v
sp --sync # sp -S
sp --list # sp -l
sp --stats # "prints the stats"
sp --about # "shows version, author, and project web home page url"
sp --docs # "shows web docs"
sp --contribute # "shows a short message an repo url"
sp --donate # "show a nice message and the url to donate"
sp # "open the gui app or shows an awesome ascii art for super-productivy with useful info, this behavior still requires thinking"
```


This is a starting command map, not a commitment that every option or command is final.
Task entry and project resolution

The standard form uses the app’s inline syntax:

```sh
sp task add "Call Anna +ProjectName @tomorrow 3pm"

```
--project is a fallback when no inline +ProjectName is present:

```sh
sp task add "Call Anna @tomorrow 3pm" --project "ProjectName"
```

If both specify a project, inline `+ProjectName` takes precedence. If a required project is missing, null, or invalid, return a clear error instead of silently selecting a project. Follow the app’s parser for dates, times, and other inline syntax.

add always allows another task with the same name. create follows the app’s existing duplicate behavior rather than imposing a new title-only rule. If creation is rejected as a duplicate, report the existing task’s ID and project without changing data. The exact duplicate rules need to be checked against the app’s implementation.

## Task targeting and completion

Task lookup accepts a stable ID or an unambiguous title. If a title matches multiple tasks, report the candidates and require a more specific selection.

complete toggles completion in either direction, but normally only for a task in today’s scope and the active project. Supplying an explicit ID permits targeting a task outside that scope, including an archived project. In interactive use, confirm before toggling an out-of-scope or archived task; in scripts, require --yes. Report the task and resulting state.
Timers

Support starting, stopping, and checking timer status as core CLI workflows. Follow the app’s single-active-timer behavior. If starting a timer switches the active task, report that clearly. Resolve task names with the same ambiguity rules as other commands.

## Backups and settings

Backups are manual only for now. Design create, list, and restore as a set, covering the complete app data state. Restoration should identify its target and require confirmation in interactive use, with an explicit override for scripts.

The initial settings should include deletion confirmation, output preferences, and backup location. Do not include a default project setting; project choice remains explicit. Deletion confirmation defaults off, with a per-command override. Any setting that changes data-loss risk should be visible and documented.

## Integration constraints to verify

Before implementation, inspect the repository to confirm the current task-creation and duplicate behavior, task scope semantics, inline parser rules, timer behavior, data ownership, backup/restore format, supported platforms, and preferred package and entry-point conventions. The existing REST API is a possible integration reference, not a substitute for the headless architecture this specification targets.

This is a solid first interface draft, not yet a complete feature-by-feature specification.

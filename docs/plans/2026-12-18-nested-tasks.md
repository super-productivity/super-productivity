# Nested tasks (three levels) — plan

**Status:** Revision 4 (2026-12-18). Phase 1a (display only) and Phase 1b parts 1 (sync fuzz nest mix), 2 (editing) and 3 (Later today) built, in one PR with the release-gate tests and the docs.

Revision 2 stored the third level physically (`parentId` three deep) and relied on payload shaping so released clients would apply every op correctly. The Codex review found data-loss paths that shaping cannot close: archive and trash restore drop level 3, undo snapshots are corrupted, and project moves diverge under concurrent adds (§15).

Revision 3 keeps the stored tree two levels deep. The third level is recorded as a fact on the child, so released clients keep applying every op they already understand.

Revision 4 narrows v1 after the second review round. Revision 3 moved, promoted and deleted a middle task together with its sub-subtasks through sequences of ops. Those sequences could overwrite the middle task's own tracked time, or rebuild a stored third level when one op lost a conflict (§6.2, §15). In v1, each move affects one stored task. A middle task's sub-subtasks stay behind as ordinary subtasks when it is moved, converted or deleted; nothing is lost.

**Closes / consolidates:** #2657 (47 👍, the most-upvoted open issue, "community feedback wanted"). Older duplicates: #643 (23 👍, 2020), #4816, #9644. Related: #7307 (CalDAV sub-subtasks are flattened inconsistently), #11554 (docs say "one level"), #6364 (GitHub sub-issues, separate work), #2173 (task relationships, closed). Earlier attempt: PR #8038 (closed 2026-09-25, see §11).

---

## 1. Problem

Super Productivity allows one level of subtasks. People who plan bigger pieces of work hit the wall at the second level:

- "Write thesis → Chapter 2 → find sources"
- "Move flat → Kitchen → order boxes"

Today they have three workarounds, and each costs something:

- Flatten the tree and lose the structure.
- Put the third level into notes checklists. These have no time tracking, no scheduling and no done state in lists.
- Keep a second app for the outline.

The request has been declined three times (2020, 2021, 2024). The June 2026 attempt (PR #8038) was closed because it changed reducers and so diverged from released clients.

The demand has not gone away:

- #2657 is still the most-upvoted open issue.
- The market scorecard rates our subtask depth "Worse" than TickTick, Todoist and Tasks.org (`docs/market/scorecard.md:591`).
- Organization is a "must not lose badly" area (`docs/market/README.md:55`).

## 2. Does it earn its place?

- **Demand:** 47 + 23 👍 across the two main issues, 23 distinct commenters on #2657, three duplicates, a bounty offer, and a contributor ready to build a tree-view plugin because core said no.
- **Why core, not a plugin:** a plugin can only _display_ a tree stored somewhere else. It can't put a level-3 item into Today, track time on it, schedule it, or archive it with its parent. That is the part users ask for.
- **Feature creep check (principle 2):** no new entity and no new action type. The only additions are one optional field on a task and two optional shortcut fields in the keyboard config.
- **Noise check (principle 3):** no badges, no progress bars, no new always-visible UI, no notices.
- **Keyboard check (principle 4):** indent and outdent become keyboard actions with a default binding (§7.2).
- **Muscle memory (principle 5):** every existing shortcut and gesture keeps its meaning. The new shortcuts act on subtasks only, so a top-level task keeps what the arrow keys do with any modifier (§7.2).

## 3. What other apps do

| App                 | Depth                | How you nest              | Today / smart lists                              | Time roll-up   |
| ------------------- | -------------------- | ------------------------- | ------------------------------------------------ | -------------- |
| TickTick            | 5 levels             | drag, "Link Parent Task"  | smart lists show subtasks; no drag-to-nest there | not documented |
| Todoist             | 4 levels             | Ctrl+] / Ctrl+[, drag     | subtasks expandable under the parent             | not documented |
| Tasks.org           | not documented       | Tab / Shift+Tab (desktop) | not documented                                   | not documented |
| OmniFocus           | no documented limit  | indent in the outline     | children inherit container dates                 | not documented |
| Things 3 (contrast) | 1 level (checklists) | n/a                       | checklists never shown in Today                  | n/a            |

Researched December 2026 (sources at the end).

**We take:**

- a hard cap of three levels;
- keyboard indent and outdent;
- the whole tree moves with its top-level task;
- collapse per task.

**We deliberately don't take:**

- automatic completion of a middle task when its sub-subtasks are done. The existing opt-in setting keeps completing a top-level task once all its stored subtasks are done, and those include the sub-subtasks;
- date inheritance;
- drag-to-nest inside Today;
- unlimited depth.

**We design ourselves:** how time adds up across levels, because no app we researched documents it. Rule: a middle task shows its own time plus its sub-subtasks' time (§6.5).

## 4. Goals and non-goals

**Goals**

1. Tasks nest three levels deep (task → subtask → sub-subtask) in project, tag and Today views and in the detail panel.
2. Keyboard-first: indent and outdent between levels 2 and 3, bound by default, plus "Add subtask" on a subtask in the context menu and detail panel.
3. Time and estimates stay correct at every level. This work adds no path that loses tracked time.
4. Released clients never lose a task or tracked time because of nesting, and never trigger REPAIR. They apply every op the same way new clients do and show sub-subtasks as ordinary subtasks. At worst, an action on an old device or a conflict undoes a grouping (§6.3).
5. No reducer change, no new action type, no schema bump, and no wait for a version floor.

**Non-goals (v1)**

- More than three levels.
- Operations on a middle task's whole group: moving it to another parent, promoting it to the top level or deleting it together with its sub-subtasks, and play on a middle task starting a sub-subtask. Each needs its own design (Phase 2, §6.2).
- Keyboard indent of a top-level task and keyboard outdent to the top level. The existing drag and "Convert to main task" stay as they are (§7.2).
- Nesting inside repeat templates (§8.3).
- Level-3 awareness in the worklog, exports, planner, schedule and boards. They show a sub-subtask as a subtask of its top-level task, as today. A list view renders task rows, so it keeps the nesting inside a listed top-level task; a middle task or sub-subtask that is a row of its own there stays flat, because the view counts and moves its rows.
- Drag that creates a group: dropping onto a subtask without nested children, or dropping a multi-selection into a subtask list.
- Integrations that write level 3 (Phase 3, optional).

## 5. Data model

The stored tree does not change. Top-level task R has `subTaskIds = [M, G1, G2, X]`, and every one of them has `parentId = R`.

One new optional field on `Task`:

- `nestedUnderId?: string | null`. The final name is settled in the PR.
- It is set only on a subtask, and it names a sibling subtask (same `parentId`).
- In the example, `G1.nestedUnderId = M` and `G2.nestedUnderId = M`. New clients show G1 and G2 under M. Released clients show all four as subtasks of R.

**The nesting is derived, never repaired.** A task has a _candidate link_ when both of these hold:

1. `nestedUnderId` is set, and the target exists in active state and is not the task itself.
2. Both tasks have a `parentId`, and the two are equal (they are stored siblings).

The link is honored only when the target has no candidate link of its own. This check is not recursive. It caps the depth at 3, and in any cycle or chain (A→B→A, A→B→C) every task whose target has a candidate link shows as an ordinary subtask.

A link that isn't honored is **inert**. Inert values are never validated, repaired or cleared by an effect. An explicit user action clears the field by writing `null`, because a change set to `undefined` is dropped by JSON and never reaches other devices.

**Order:** inside a top-level task, display order comes from `R.subTaskIds`. Level-2 rows appear in that order, and each is followed by its nested children in their stored relative order. There is no new ordering list. `addSubTask` has no position, so a new sub-subtask is appended to `R.subTaskIds`. The stored order can then be `[M, X, G]` while G shows under M; outdenting G shows it at its stored place, after X. Accepted in v1.

**Why this shape:**

- Sync rule 13: the fact lives on the child and membership is derived. There is no new denormalized list.
- Rule 11: the field is optional, and "absent" means "not nested".
- Rule 10: no schema bump.

**Released clients keep the field as plain data:**

- Full-state validation uses typia `createValidate`, which allows extra properties. Checked in v18.0.0 and v20.3.2 (`validation-fn.ts`).
- Update, bulk update, add, move, conversion, archive, flush, restore, undo, repair and full-state import spread or patch tasks without a field whitelist (Codex audit, §15).
- Precedent: `wontDoOn`, with its released-client E2E (`supersync-wont-do-released-client.spec.ts`).

Two paths drop the field, both harmlessly:

- **Duplicate** builds copies field by field, so copies start flat on every version (v18.0.0 context menu, HEAD `task-duplicate.service.ts`).
- **Archive compression** removes subtasks of old archived tasks and adds their time to the parent, as it does for every subtask today.

The `wontDoOn` E2E also shows the catch: a released client never clears a field it doesn't know, and when its copy wins a conflict it can bring an old value back. Under the rules above, a leftover value is either inert or an earlier nesting, and no v1 action deletes or moves a task because of a link (§6.3).

## 6. Sync design

### 6.1 The constraint

Released clients stay in use indefinitely:

- There is no version floor. #10397 is planned, not built.
- There is no desktop auto-updater (ADR #8).

Every op must be applied identically by released reducers. Because the stored tree stays two levels deep, every released cascade keeps working unchanged: delete, archive, restore, trash, tag delete, project move and delete, short syntax, the play redirect and the Today rules.

### 6.2 Which op carries each user action

| User action                                                                                                                            | Op a new client emits                                                                                                                                                                       | Released receiver                               |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Indent a level-2 task under the nearest level-2 row above it (if that row is a sub-subtask, under its middle task: G joins that group) | `updateTask(G, { nestedUnderId: M })`                                                                                                                                                       | stores the field; shows G flat                  |
| Outdent level 3 → 2                                                                                                                    | `updateTask(G, { nestedUnderId: null })`; G shows at its stored position                                                                                                                    | same                                            |
| Add a sub-subtask to M                                                                                                                 | `addSubTask` with parent R and `task.nestedUnderId = M`; appended to `R.subTaskIds`, so it shows last in M's group                                                                          | an ordinary subtask of R                        |
| Reorder inside a group or among level-2 rows (drag, move up/down)                                                                      | `moveSubTask` with `srcTaskId = targetTaskId = R`; the new client turns the displayed position into an `afterTaskId` anchor, because the stored neighbour may belong to another group       | unchanged                                       |
| Drag G into, out of or between groups, also to another top-level task Q                                                                | `moveSubTask(G, R → Q)` if the parent or the stored position changes, then `updateTask(G, { nestedUnderId })` if the level changes. The same two ops the shortcuts emit one after the other | an ordinary subtask at the same stored position |
| Drag a top-level task T into a group                                                                                                   | the existing `convertToSubTask`, then `updateTask(T, { nestedUnderId: M })`                                                                                                                 | an ordinary subtask of R                        |
| Drag M to another top-level task Q                                                                                                     | one `moveSubTask(M, R → Q)`. Its nested children stay under R as ordinary subtasks                                                                                                          | M under Q, its former group under R             |
| Delete M, or convert M to a top-level task (menu or drag)                                                                              | the existing op on M only. M's nested children stay subtasks of R; their links go inert and they show as ordinary subtasks                                                                  | unchanged                                       |
| Delete, archive, restore, tag delete, project move or delete, short syntax of R                                                        | unchanged                                                                                                                                                                                   | unchanged: the whole stored tree goes along     |
| Duplicate R                                                                                                                            | existing op; the copies have no link and start flat                                                                                                                                         | unchanged                                       |
| Track time on any task, including M                                                                                                    | unchanged; time rolls up to the stored parent                                                                                                                                               | unchanged                                       |

**Why v1 actions stay this small.** Each one is an existing op on one task, or a short sequence of them in which losing any op costs only grouping or position (revised on 2026-12-19 for drags). Revision 3 moved, promoted and deleted M's group with op sequences. The second review round showed three problems, verified in code:

- **Promotion erases M's own time.** `convertToMainTask(M)` followed by `moveSubTask(G → M)` makes `moveSubTask` recompute M's time and estimate from its new stored children (`task.reducer.ts`, `reCalcTimesForParentIfParent`), so M's own tracked time and estimate are overwritten.
- **A lost promotion rebuilds a stored third level.** Released `moveSubTask` only checks that the target exists and that no cycle forms. If the promotion loses a conflict, G still moves under M while M stays under R.
- **Group delete needs more than it looks.** The undo meta-reducer keeps one payload (`undo-task-delete.meta-reducer.ts:42`), `restoreDeletedTask` doesn't recompute the parent's totals, and the trash restores each task separately.

Moving a whole group between parents also needs its own design in Phase 2. A sequence of moves can empty R, allowing one device to convert R to a subtask while another adds a child to R. A concurrent delete of the last remaining sibling can also leave the devices with different totals for R. The two upload orders are covered in `supersync-nested-subtasks.spec.ts`.

### 6.3 What a released device does with a nested tree

| Old device does                                  | Result on all devices                                                                                                                                                                                                              | How bad                                                                                                                               |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Shows R                                          | sub-subtasks appear as ordinary subtasks, in `R.subTaskIds` order                                                                                                                                                                  | cosmetic                                                                                                                              |
| Starts play on R                                 | starts R's first open direct child, possibly M; time lands on M itself, counts toward R, and shows in M's total on new devices                                                                                                     | none                                                                                                                                  |
| Deletes, moves or converts M                     | M's nested children stay as ordinary subtasks of R, the same as on new clients in v1                                                                                                                                               | none                                                                                                                                  |
| Moves G to another task and later back           | the old link becomes valid again; G is nested under M again                                                                                                                                                                        | cosmetic. A drag on a new client clears the link, because its row would otherwise jump into M's group when M follows to the same task |
| Edits G while a new device indents or outdents G | the outcome depends on which edit wins and on the resolving client's version. Current clients merge disjoint field edits, so both survive; an older client's whole-task copy can bring back an earlier nesting or drop the new one | low: grouping only                                                                                                                    |
| Deletes, archives or restores R                  | the whole tree goes along, as today                                                                                                                                                                                                | none                                                                                                                                  |

No path leads to REPAIR or to a lost task. A revived or lost link changes grouping only, because no v1 action deletes or moves a task because of a link. Release notes and docs say: "Older app versions show sub-subtasks as normal subtasks."

### 6.4 Effects and write rules stay unchanged

Every rule that decides what an effect **writes** keeps using the stored `parentId`. If two app versions used different rules, they would undo each other's writes after every sync. The write sites are:

- `selectTodayTagRepair` / `repairTodayTagConsistency$`
- `preventParentAndSubTaskInTodayList$`
- the Today handling in `task-due.effects.ts`
- `task-related-model.effects.ts` and `task-internal.effects.ts`
- `planTasksForToday`'s `parentTaskMap`
- `isAutoMarkParentAsDone`

The canonical selectors that these effects read (`tag.effects.ts`, `work-context.selectors.ts`) stay unchanged; grouping happens downstream, for display only. One exception feeds only the move shortcuts: `selectUndoneTaskIdsForActiveContext` leaves out a sub-subtask shown under a listed middle task, so a move passes a visible row. The Phase 1 PR lists all of these as must-not-change. Nothing writes based on `nestedUnderId` except an explicit user action, and no effect reacts to a remote change of the field (sync rules 1–2).

**Display-only rule for flat lists** (Today, tags): when a task's nest target is shown in the same list, the task renders under it instead of on its own. An open task under a done one keeps its own row in the open list, so finishing M can't hide open work in the Done section. Every total or count over such a list sums each task once from its stored values, never from displayed group totals, so nothing is counted twice.

### 6.5 Time and estimates

- **Stored values don't change.** G's time rolls up into R as today. R's stored total is the sum of all its subtasks, including M's own time.
- **M's display:** M shows its own value plus its nested children's, for time spent, estimate and time left. This is display only and is never written into task fields or op payloads.
- **Display objects never reach a dispatcher.** Today the task row passes its task object to delete, duplicate and the estimate dialog, and delete, undo and archive persist that object's `subTasks`. So the canonical `TaskWithSubTasks` (R with its full flat `subTasks`, every stored time field) stays untouched. Display children, the display parent and the sums are separate inputs. Tests check the captured payloads.
- **Play on M** tracks M itself in v1, as for any stored leaf. The time goes into M's own value and shows in its sum. Starting M's first open nested child instead is Phase 2: it needs one resolver at every start site (`TaskService.setCurrentId`, auto-next, focus mode, plugins, app-auto-track, the idle dialog, tracking presence, MCP and REST, where the returned task id must match).
- **M's own values:** M's own time and estimate stay part of its sum. The list row shows the sum and has no inline estimate edit, as with any parent. The detail panel's existing time and estimate dialog edits M's own values.
- **No transfer when M gets its first nested child.** Released `addSubTask` copies a parent's time to its first stored subtask; that doesn't apply here, because the stored parent is R. Indenting therefore never overwrites tracked time.
- **Unchanged:** worklog, exports, metrics, planner, schedule and boards keep working on the stored tree. So do `getTimeLeftForTask` and `mapEstimateRemainingFromTasks`, which keeps Today's remaining estimate correct.
- **Done:** completing all of M's nested children does not complete M. The existing opt-in auto-complete still completes R once every stored subtask is done, M and the sub-subtasks included. "Hide done" never hides a done middle task that still has open nested children (today `filterDoneTasks` drops every done row).

### 6.6 Conflicts

- Every v1 op is an existing single-task action. The new client adds no multi-entity action and no new crossing (sync rule 14).
- **Existing stop, not new:** a remote multi-entity `updateTasks` (for example the day-offset `dueDay` migration in `global-config.effects.ts`) that crosses a local edit of the same task already reaches `UnsupportedMultiEntityConflictError`, because the planner checks remote multi-entity ops before field merging. A nesting edit is one more single-task edit of that kind. An integration test pins that it behaves exactly like a title edit there, in both directions.
- E2E in both conflict directions:
  - indent G under M vs delete M (G stays, as an ordinary subtask);
  - add a nested child to M vs delete M (the child stays, as an ordinary subtask);
  - indent G vs a title edit of G on an old device (§6.3);
  - indent G under M vs indent M under X on another device (M ends up nested; G's link goes inert);
  - move M to another task vs indent another child under M.
- **Pre-existing and not made worse** (recorded, no fix in this work):
  - concurrent archive of R vs adding a subtask to R;
  - the 1,000-entity cap on very large bulk deletes;
  - `restoreDeletedTask` doesn't recompute the parent's time and estimate after an undo;
  - adding a subtask to R while another device deletes R's only subtask can leave the two devices with different time (the delete leaves R's time in place, and the add then copies it to the new first subtask). reproduced on 2026-12-19 in the sync harness with plain subtasks, in both upload orders, so it is its own issue: #12604, because it affects every subtask today (sync rule 15).

## 7. UI and interaction

### 7.1 Rendering

- **Subtask list:** R's subtask list leaves out the nested rows with `filterOutNestedRows(rows, targetById)`, computed once per list in a `computed()`. M's row renders its nested children in a nested list. Level-3 rows have no "add subtask".
- **One parent flag per task.** Today every "is this a parent?" check reads the stored `subTaskIds` / `subTasks` length, so M would count as a leaf. The task row computes its displayed children once, `childTasks()` with `hasChildTasks()`, from the memoized nest index. Template code reads those signals, never a function call (hot path). These sites count M as a parent:
  - `task.component.html`: estimate edit, time display, the subtask list, and the ArrowLeft / ArrowRight collapse handlers;
  - the context menu's estimate item (`task-context-menu-inner.component.html:259-325`); the track and focus items stay, because M is trackable in v1;
  - the detail panel's estimate and subtask list;
  - "hide done" (§6.5).

  Phase 1a starts with a grep of `subTaskIds.length`, `subTasks?.length` and `parentId` used as "is a parent", with a decision for each site in the PR.

- **M with nested children looks like a parent:**
  - it shows sums and has no inline estimate edit;
  - collapse stores `_hideSubTasksMode` on M through `updateTaskUi`, which exists in v18.0.0. The toggle and the keyboard collapse count M's nested children, not its empty stored list.
- **M outside its tree:** when M appears on its own (Today or tag lists without R), it still renders its nested children. They come from a memoized `selectNestedChildrenByTaskId` that keeps object identity stable for unchanged groups. The existing per-task cache keys a task by its stored children (`task.selectors.ts:860-883`), so a standalone M needs its nested children as its own dependency.
- **Detail panel:** M's panel lists its nested children, and "Add subtask" adds one. G's panel links to M as its parent. The panel's add button and keyboard path today share the sibling-add logic (`task-detail-panel.component.ts`); they are split deliberately.
- **Parent title (Phase 1a).** A subtask shown outside its parent's list carries the parent's title above it (`parentTitle()`, `task.component.html:48`). In Today and tag lists, G shows M's title, not R's; otherwise those core views would show a different tree than the project view does. The same display parent applies to search results and navigate-to-task, which expands R and then M. Navigation's exception for the tracked task assumes one ancestor (`navigate-to-task.service.ts`) and is extended. Only the immediate parent's title is shown, with no breadcrumb.
- **Elsewhere:** focus mode, worklog rows and boards show the stored parent's title (R) for G in v1.
- **Phase 1a site decisions** (grep of `subTaskIds.length` / `subTasks.length` outside the store and op-log, 45 files):
  - _Switched to the display flag_ (M counts as a parent): task row estimate edit, time display, subtask list, `hasNoSubTasks` class and ArrowLeft / ArrowRight; `toggleSubTaskMode`; the context menu's estimate item; the detail panel's subtask list; task-list hide-done.
  - _Kept on stored children, M stays trackable in v1:_ hover play button, the context menu's focus, track and stop items.
  - _Kept on stored children, display of the stored tree_ (§6.5 "Unchanged"): worklog rows and exports, daily summary, task summary table, planner task, metrics, recently deleted and archived-task dialogs, `getTimeLeftForTask`, `sumSubTaskTimeLeft`, the detail panel's estimate (§6.5).
  - _Kept on stored children, focus moves:_ done-focus in `task.component.ts` and `task-focus.service.ts` skip a stored parent's subtree only; after marking M done, focus may land on its nested child. Cosmetic.
  - _Kept on stored children, write path or stored-tree rules:_ bulk actions, convert to subtask, repeat templates and cleanup, archive and restore, markdown paste, REST and plugin bridges, project and work-context moves, time sync, issue providers, blank-task check, the work view's add-subtask draft (level-2 add is Phase 1b).

### 7.2 Keyboard and creation

- **"Add subtask" (`A`) keeps its meaning.** On a top-level task it adds a child; on a subtask it adds a sibling, as today (principle 5).
- **New: `Alt+A` adds under the focused task** (decided on 2026-12-20; optional keyboard field `taskAddSubTaskUnder`). On a subtask it opens the same draft as the context menu's "Add subtask", on a top-level task it does the same as `A`, and on a nested subtask it says that tasks nest up to three levels.
- **New: indent and outdent.** These are two new optional keyboard fields (sync rule 11). The proposed default is **`Alt+Shift+→` / `Alt+Shift+←`**: no shortcut is bound to it today. The expand and collapse branches take the arrow keys with any modifier, so the combo did open and close a task by accident of that check. On a top-level task it still does; on a subtask it now nests. The obvious alternatives are taken:
  - `Ctrl+Shift+←/→` is the planner's "move one day". The planner's key handler returns early when any configured task shortcut matches, so binding it would silently break that shortcut. Boards also document it for "move to the adjacent panel".
  - Tab / Shift+Tab move keyboard focus and stay free for accessibility.
  - `Ctrl+[` / `Ctrl+]` need AltGr on German keyboards.

  Phase 1b checks the default against OS shortcuts on Linux, macOS and Windows, and against the planner and board handlers. If it conflicts, the fields ship unbound and decision 3 comes back to you. The new combos are checked before the unmodified `ArrowLeft` / `ArrowRight` collapse and expand branches in `task-shortcut.service.ts`, with a test for the order.

- **They act only between levels 2 and 3:**
  - Indent nests a level-2 task under the nearest level-2 row above it that is shown; rows hidden by "hide done" are skipped, and a collapsed family offers none. No effect on a top-level task. Refused on the first subtask, on a level-3 task, and on a level-2 task with nested children (that would make four levels).
  - Outdent turns level 3 back into level 2. Refused on level 2, no effect on a top-level task.
  - Why not between the top level and level 2: that would go through `convertToSubTask`, which first shipped in v18.9.0, so v18.0–v18.8 can't apply it; and the drag path's `convertToMainTask` omits `parentTagIds`, which v18.0.0 expects. The existing drag and "Convert to main task" stay unchanged; the shortcuts don't widen that surface.
  - A refusal shows a short snack that says why.
- **Move up / move down** (existing shortcuts) on a subtask move it among its displayed neighbours. Today `TaskService` uses the stored neighbours (`task.service.ts:613-620, 666-673`); the new client maps the displayed move to an anchor in `R.subTaskIds` (§6.2). Past the edge of its group, a sub-subtask moves its middle task, as a first subtask moves its parent today: among M's siblings inside the family, or in the list when M shows on its own (Today without R).
- **Context menu and detail panel:** "Add subtask" on a level-2 task creates a level-3 child. Today that menu item only shows when `!task.parentId` (`task-context-menu-inner.component.html:312`), so the condition changes. On a subtask the item shows `Alt+A`, because `A` adds a sibling there. "Indent" and "Outdent" items cover restructuring.

### 7.3 Drag and drop

- **Inside a list:** dragging inside a group, or among R's level-2 rows, reorders: `moveSubTask` with `srcTaskId = targetTaskId = R`, anchored as in §6.2.
- **Across levels** (changed on 2026-12-19; nested lists were isolated before): a subtask or a top-level task can be dropped into any group that is shown, and a nested row can be dropped among any level-2 rows or at the top level. A nested list is identified by M, so its drops must never use that id as the stored parent: `_moveIntoSubTaskList` resolves the stored parent first and writes the link separately.
- **Where a drop lands:** over a row of the group, it joins the group. As in other subtask lists, it enters before that row and moves after it with the next pointer movement in the row's lower half. Over the pad below the last row, it becomes a level-2 row right after M. A top-level task dropped on that pad joins the group at its end, as it does on the pad of any subtask list. A task with nested children of its own never joins a group (fourth level); the group counts as part of M's row for it.
- **M dragged to another top-level task** leaves its nested children under R, just like converting M to a main task (§6.2).
- **Finding the list under the pointer:** the drag library measures lists at drag start and when the row changes lists. A list inside a row shifts when that row makes room, so a tall group could never enter the subtasks of the task it had just passed. `list-position-patch.ts` measures the lists on each pointer move instead. It applies to every task list, nested or not.
- **Rows of their own:** a subtask that Today, a tag list, Overdue or a board shows without its main task can be dropped into another main task's subtasks and moves there. Before, such a drop did nothing.
- **Not covered:** creating the first nested child by dropping onto a row, and dropping a multi-selection into a subtask list.
- **First place in a group:** it has no displayed predecessor, so the task goes to the start of `R.subTaskIds`, as for "Move up". If it is moved out of the group later, it shows as R's first subtask, not next to M.
- The existing top-level → subtask-list path (`convertToSubTask`) is unchanged; `canApplyConvertToSubTask` already refuses a target that has a parent.

### 7.4 Mobile

Indent and outdent through the context menu. No new gestures.

## 8. Behavior per area

| Area                                                                                      | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Size | Phase |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ----- |
| Model, helpers                                                                            | optional field; candidate-link rule, `getNestTarget`, `filterOutNestedRows`, `nestedChildrenOf` in `src/app/util/` with structural types (lint: `util/` can't import `features/`)                                                                                                                                                                                                                                                                                                                                                                                                                                   | S    | 1a    |
| Sync snapshot field lists                                                                 | add the field to `OPTIONAL_TASK_FIELDS` and to the after-v19.2 exclusion set, as for `wontDoOn` (`time-preserving-task-snapshot.util.ts`); not in the plain-field conflict overlay (`fold-sync-time-spent.util.ts`), like `wontDoOn`. Decided in 1b part 2: it stays out. An integration test runs an indent and an outdent concurrent with tracking on another device, in both upload orders, and the link survives. Over 150 nest-mix fuzz seeds, every signature on the link also shows with a rename or notes edit instead (sync fuzz README), so the overlay would fix nothing nesting-specific (sync rule 15) | S    | 1a    |
| Plugin and REST writes                                                                    | reject the field in plugin updates (`REJECTED_UPDATE_FIELDS`, like `wontDoOn`); REST input drops it, since it isn't in `ALLOWED_TASK_FIELDS` (also like `wontDoOn`)                                                                                                                                                                                                                                                                                                                                                                                                                                                 | S    | 1a    |
| Selectors                                                                                 | memoized nested-children map; display totals for middle tasks; display parent for G                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | S–M  | 1a    |
| "Is a parent" checks                                                                      | grep and decide each site (§7.1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | M    | 1a    |
| Task list, task component                                                                 | grouped rendering; canonical and display inputs kept apart; parent look for a middle task; depth-aware add                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | M    | 1a    |
| Today and tag lists, search, hide done                                                    | display-only nesting rule; totals count each task once; G shows M's title; a done M with open nested children stays visible                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | S    | 1a    |
| Navigate to task                                                                          | expand R, then M                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | S    | 1a    |
| Release-gate tooling                                                                      | pinned bundle for v20.4.0; matrix job (§10); sync fuzz seeds real subtask families with nest and unnest intents and compares nesting, relationships, daily time, estimates and archive contents                                                                                                                                                                                                                                                                                                                                                                                                                     | M    | 1b    |
| Indent, outdent, add sub-subtask, move up/down                                            | keyboard fields with a default binding, context menu, detail panel, displayed-neighbour reorder                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | M    | 1b    |
| Group operations on M (promote, delete with one undo)                                     | own design and review; the revision 3 op sequences are unsafe (§6.2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | M–L  | 2     |
| Play on M starts a nested child                                                           | one resolver at every start site (§6.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | M    | 2     |
| Duplicate keeps nesting                                                                   | preallocate the copies' ids and remap the links                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | S    | 2     |
| Bulk selection                                                                            | bulk actions on M include its nested children                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | S    | 2     |
| Markdown paste and export                                                                 | three levels                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | S    | 2     |
| Drag across levels                                                                        | §7.3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | M    | 1b    |
| Integrations (sync-md nesting, CalDAV #7307, importers, field in the REST and plugin API) | on demand                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | M    | 3     |

### 8.1 Not changed

- Reducers, validation and REPAIR.
- Archive, compression and flush.
- Project and tag cascades.
- Time-tracking ops and every start site.
- Worklog, exports, planner, schedule, boards, MCP and REST.

### 8.2 Long-term cost and public contract

- **Persisted:** one optional string on `Task`, kept forever. Released clients store it as plain data.
- **APIs:** not exposed in the plugin API types or the REST input schemas in v1. Plugin updates reject it and REST input drops it, as they do `wontDoOn`. Task objects that plugins read carry it as an extra, undocumented property.
- **sync-md and other round-trip writers:** they keep writing subtasks flat. Phase 1b checks that they update tasks with partial changes and so don't wipe the field. If one rebuilds whole tasks, it is fixed there.

### 8.3 Performance and repeat templates

- **Performance (task component is a hot path):**
  - The nested-children map is rebuilt when tasks change, once per time-tracking tick. That is the same scale as existing task selectors.
  - Unchanged groups keep their identity, so a tick on G re-renders only G's row and the sums above it.
  - No template function calls.
  - Profiled 500 top-level tasks × 5 subtasks × 3 sub-subtasks (10,500 tasks, 1,050 rows on screen; optimized builds of the merge base and the branch, desktop Chromium, 2026-12-19). Each cell is the range over three rounds:

    | Measured                          | Before, flat | Branch, flat | Branch, all nested |
    | --------------------------------- | ------------ | ------------ | ------------------ |
    | Tracking, script time per second  | 9–15 ms      | 10–12 ms     | 24–53 ms           |
    | Scroll, 95th percentile frame     | 17 ms        | 17–33 ms     | 17–33 ms           |
    | Collapse a top-level task         | 26–130 ms    | 35–68 ms     | 42–120 ms          |
    | Expand a top-level task           | 42–64 ms     | 56–116 ms    | 58–122 ms          |
    | Collapse / expand a middle task   | –            | –            | 50–72 / 44–85 ms   |
    | Drag a subtask, script per move   | 6–16 ms      | 10–18 ms     | 13–16 ms           |
    | Drag a main task, script per move | 0.4–0.8 ms   | 0.7–1.8 ms   | 2.1–2.3 ms         |

    The three runs shared the machine, so differences below about 2× in scroll, collapse and expand are noise. The tracking cost is real: a CPU profile puts 12 ms per second into rebuilding the nest index for 7,500 links and most of the rest into re-checking the visible rows. Without links the rebuild is a 1.7 ms scan. Left as is, because it grows with the number of links and 7,500 is far above real use. The drag rows were measured on 2026-12-20. The same build with and without `list-position-patch.ts` differs by 0.2 ms per pointer move, and the frame rate is the same; measuring only the lists under the pointer was slower.

- **Repeat templates** never store the field.
  - With "inherit subtasks" on and auto-update on (the default), the newest instance's stored subtasks become the template. A sub-subtask is therefore copied to later instances as an ordinary subtask, without nesting.
  - Repeat cleanup compares an instance with its template without looking at nesting, so an indent-only change doesn't protect an otherwise matching instance from cleanup. This is the same as for any subtask change that leaves the template match intact.
  - Tests: inheritance on and off, auto-update, and the skip-overdue cleanup.

## 9. Phasing

Sync PR rule: at most five open, so PRs are staged.

**Phase 1a: read path (1 PR).** Model field, helpers, sync snapshot field lists, plugin rejection and REST drop, selectors, the parent flag at every "is a parent" site, grouped rendering, display totals, the Today display rule, the parent title and navigation. No released or published client can create nesting until Phase 1b ships, so the field can't arrive through sync yet, and master stays safe to auto-publish.

- Verify: unit specs with hand-written trees, including every inert case (§10); captured delete, duplicate and estimate payloads use canonical objects; `frozen-state.spec.ts` green; existing task-list E2E unchanged.

**Phase 1b: write path and entry points (2 PRs).**

1. Release-gate tooling (§8).
   - Verify: the gate fails against a deliberately broken build before it is trusted to pass.
   - Status (2026-12-18): the sync fuzz `nest` mix is built: indent, outdent and add-under-a-middle-task intents on two seeded subtask families, with `task.nestedUnderId` in the ledger. It fails on a broken build: dropping a remote outdent (`nestedUnderId: null`) in `convertOpToAction` fails the oracle spec with divergence, older-write-won and restart signatures. The random sweep (`sync-fuzz-seeds.benchmark.ts`, 30 seeds of 2026-12-18) fails 23 seeds, since no pin covers the new mix yet. One signature is on the new field: a delete crossing an outdent leaves `null` on the outdenting device and no field on the others, because the LWW recreate drops `null` values from a partial entity (`lww-update.meta-reducer.ts`). Both mean not nested, so users see the same result; the part 2 outdent E2E should expect "not nested", not `null`. A delete crossing an indent keeps the link everywhere. The other signatures predate nesting: subtask order after concurrent adds or a recreate (the same with a rename), and parent time after deletes crossing tracking (same without the nest intents and without the branch's sync change; #10862, #10381). Against the merge base (a3e42f7445), the other five mixes run the same steps on all 150 seeds and show the same signatures (the `sync-fuzz:compare` logic, run on an archive of the base since the sandbox blocks `git worktree add`). The bundle pins and the released-client E2E move to part 2: their scenarios need the indent to create nesting. Of the §8 comparisons, nesting, relationships (`parentId`, `subTaskIds` through the divergence oracle) and daily time are covered; estimates and archive contents are not: the harness has no estimate intent, and its archive intent takes only top-level tasks without subtasks, because the ledger keys an intent by one entity. Archiving a nested family is covered by Scenario 2 of the released-client E2E in part 2; an estimate intent waits until nesting writes estimates (it writes none today).
2. Indent, outdent, "add subtask" on level 2, reorder and move up/down, and the shortcut fields with their default. Write an E2E reproduction first for each flow.
   - Verify: one E2E per entry point; a depth-4 attempt is refused; the planner's `Ctrl+Shift+←/→` still moves a day; the default combo does nothing else in the planner, boards or text inputs.
   - Status (2026-12-18): built. Indent and outdent from the keyboard (`Alt+Shift+→/←`, two new optional keyboard fields) and the context menu; "Add subtask" on a level-2 task (context menu, detail panel, the inline draft) adds a sub-subtask; `A` keeps adding a sibling, in the same nested group on a sub-subtask; move up/down stays among the displayed neighbours. E2E `nested-subtask-editing.spec.ts` covers each entry point, the depth refusal and reload. The combo needs a focused task row, so title inputs ignore it (E2E); planner rows are not task rows and their handler ignores `Alt`, so `Ctrl+Shift+←/→` keeps moving a day there; boards render task rows and apply it as lists do. OS check: `Alt+Shift+Arrow` is not a system shortcut on macOS outside text fields, Windows or GNOME. sync-md and the plugin batch path copy only `title`, `notes`, `isDone`, `timeEstimate` and `subTaskIds` (`task-batch-update.reducer.ts`), so they never wipe the link. The conflict overlay decision is in §8.
   - Before the first write (from the branch review): settle the clear value. The LWW recreate of a partial entity drops `null`, so a delete that crosses an outdent stores "not nested" two ways (`null` on one device, no field on the others); `''` would survive the recreate but changes the field's type. Point the sync fuzz `nestTask` and `unnestTask` intents at whatever the indent and outdent dispatch, if that differs from one `updateTask`.
3. Tracked sub-subtask in "Later today" (found in the Phase 1a audit). The panel and the main list's tracked-task rules (`selectLaterTodayStructure`, `_filterFutureScheduledTasksForToday`) know only stored parents. When G is tracked and M is scheduled later today, M stays in the panel with G inside it, and stays hidden from the main list. A tracked stored subtask takes its parent out of the panel instead. Extend both rules by the nest link (tracked G takes M out; tracked M takes its nested children out). Related, untracked: with R not in Today, M scheduled later today and G due today, G shows twice (inside M in the panel and as its own main-list row), since neither fold sees M in the main list's scope.
   - Verify: an E2E with G tracked and M scheduled later today, R not in Today: G's row is in the main list, not the panel; and an E2E for the untracked case showing G once.
   - Status (2026-12-19): built. `selectLaterTodayStructure` and `_filterFutureScheduledTasksForToday` follow the nest link of the tracked task, and the Today page groups the main list with the panel's rows in view, so G shows once. Both cases are E2E-tested in `later-today-nested-subtask.spec.ts`, and each test fails with its fix reverted.

**Release gate** (before 1b part 2 merges):

- The released-client E2E (§10) passes against every bundle in the matrix.
- `npm run sync-fuzz:compare` passes with nest and unnest intents.
- The timed add-vs-delete case (§6.6) has been reproduced or ruled out, and if real, has its own issue. Done: #12604.
- Full CI is green.

**Phase 2:** group operations on a middle task (own design and review), play starting a nested child, duplicate and bulk actions that carry nesting, markdown paste and export with three levels.

**Phase 3 (optional, on demand):** integrations.

Rough size for Phase 1: about 1.5k lines including tests and gate tooling, 3 PRs.

## 10. Testing

- **Unit:**
  - the candidate-link rule, every inert case: missing target, self, different parent, archived target, target with its own candidate link, two- and three-task cycles, longer chains;
  - grouping, including interleaved stored order (`[M, X, G]`);
  - display totals from hand-worked examples. Example: M has 10 min of its own, G1 has 20 and G2 has 15, so M shows 45 min, and R's stored total is 45 min plus X;
  - captured payloads: delete, duplicate and the estimate dialog receive canonical task objects;
  - drag across levels: each source and target, the refused fourth level, multi-drag.
- **Integration:** a nesting edit crossing a remote `updateTasks` behaves exactly like a title edit, in both directions (§6.6).
- **E2E (browser):**
  - create, indent, outdent and collapse;
  - track time on M and on G;
  - delete M, convert it or drag it to another task: its sub-subtasks stay as ordinary subtasks;
  - drag into, out of and between groups, and between a group and the top level;
  - duplicate R: the copy is flat;
  - Today display with M and G scheduled on their own;
  - "hide done" with a done M and an open G.
- **SuperSync E2E, both conflict directions:** the §6.6 cases.
- **Released-client E2E**, following the `@supersync released` suites (`supersync-views-released-client.spec.ts`, `supersync-wont-do-released-client.spec.ts`):
  - Bundles are fetched by `scripts/fetch-released-client-assets.sh`, which pins v18.14.0, v19.0.1, v19.1.0 and, since Phase 1b, v20.4.0.
  - Matrix: v20.4.0, v19.1.0 (the CI pin) and v18.14.0 (before the bulk-delete fix in v18.22.0). The release gate in §9 uses this matrix.
  - No build before v18.9.0, unlike first planned: v18.3.0 repairs a dataset written by the current build as soon as it joins, before any task is nested. The repair discards concurrent edits and raises the import-conflict dialog on the other devices, so such a build can't sync cleanly with the current app, nested or not. Its task reducers and validation were compared by reading only.
  - Op counts come from `getLocalOpLogSummary`. The old client acts through its own UI.
  - **Scenario 1:** a new device nests tasks, then the old device receives them. Expect: state valid, no REPAIR op, every task visible.
  - **Scenario 2:** the old device starts R, deletes M, moves M, and deletes, archives and restores R. Expect the results in §6.3 on both devices.
  - **Scenario 3:** the old device edits G's title while a new device indents G. Expect the conflict outcome in §6.3.
- **Repeat templates** (§8.3).
- **Sync fuzz:** nest and unnest intents on seeded subtask families.
- **Performance check** (§8.3).

## 11. Relation to PR #8038

Not rebased:

- The branch is 2,469 commits behind (53 conflict hunks in 34 files).
- Its data model is the stored three-level tree that this plan rejects.

**Port:**

- the nested-list rendering in the task component and the `treeDepth` input;
- indent and outdent handling, adapted to the field;
- the stack-based markdown parser with the cap as a parameter (Phase 2);
- spec cases.

New code for the max-depth check goes into a new small service, because `task.service.ts` is at 1199 of 1200 lines.

**Drop:**

- reducer depth gates;
- ancestor roll-ups and recursive cascades in reducers;
- the `canConvertTaskToSubTask` relaxation;
- the stored-depth helpers;
- the ADR text.

## 12. Docs

- **Public docs:**
  - how to nest;
  - the indent and outdent shortcuts and how to rebind them;
  - the three-level cap;
  - "older app versions show sub-subtasks as normal subtasks";
  - deleting, moving or converting a task with sub-subtasks leaves them in place as normal subtasks;
  - play on a task with sub-subtasks tracks that task; it doesn't complete itself when its sub-subtasks are done; its own time and estimate stay editable in the detail panel;
  - repeating tasks copy sub-subtasks as normal subtasks;
  - fix the "one level" statements (#11554).
- **`ARCHITECTURE-DECISIONS.md`:** a short decision record. The third level is a fact on the child (`nestedUnderId`), the stored tree stays two levels deep so released reducers stay correct, and every v1 action is one existing single-task op.

## 13. Alternatives considered

| Option                                                           | Why not (now)                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Store three levels physically, with payload shaping (revision 2) | The Codex review confirmed loss paths: archive and trash restore drop level 3; undo and conflict snapshots get corrupted; project moves diverge under concurrent adds; indenting under a timed task erases its time; partial conflict resolution keeps half a subtree. Safe only after a version floor (#10397), which is not built. |
| Group operations through op sequences (revision 3)               | Promoting or moving a group overwrites the middle task's own time; a lost promotion rebuilds a stored third level on released clients; group delete needs a grouped undo and leaves stale totals. Deferred to Phase 2 with its own design.                                                                                           |
| Store three levels physically, after the version floor           | Possible later if more than three levels are ever wanted. Nothing here blocks it.                                                                                                                                                                                                                                                    |
| Keep declining; let the tree-view plugin cover it                | Shows a tree but can't schedule, track or archive level 3. Doesn't meet the request.                                                                                                                                                                                                                                                 |
| Better checklists in notes                                       | Already exist; no time tracking, scheduling or Today.                                                                                                                                                                                                                                                                                |
| Revive PR #8038                                                  | Reducer changes diverge from released clients; 53 conflict hunks (§11).                                                                                                                                                                                                                                                              |

## 14. Decisions for the maintainer

1. **Adopt revision 4:** the third level is recorded on the child, and it ships without waiting for the version floor. Older devices show sub-subtasks as normal subtasks. Recommendation: yes.
2. **Middle tasks in v1:** deleting, promoting or moving a middle task to another main task leaves its sub-subtasks behind as normal subtasks, and play on a middle task tracks that task. Group behavior comes in Phase 2. Recommendation: yes; the designs that move the group along can lose tracked time or break older devices (§6.2).
3. **Keyboard:** `A` on a subtask keeps adding a sibling. Indent and outdent between levels 2 and 3 use `Alt+Shift+→` / `Alt+Shift+←` by default. Recommendation: keep `A`, and bind the default unless Phase 1b finds a conflict.
4. **Repeat templates stay one level** in v1; a repeating task copies sub-subtasks as normal subtasks. Recommendation: keep.
5. **Tell #2657** that core nesting is planned, before the plugin contributor builds the tree-view plugin. This is a public comment, so it's yours to post.

## 15. Review log

A fresh-context sub-agent and Codex each reviewed revisions 1–2 and revision 3. Their findings led to revision 3 (the stored tree stays two levels) and revision 4 (one op per action); the top of this plan says why. Both full lists, with the outcome of each finding, are in PR #12576's commits.

## Sources

- TickTick subtasks: https://help.ticktick.com/articles/7055782219767349248
- Todoist sub-tasks: https://www.todoist.com/help/articles/use-sub-tasks-in-todoist-kMamDo and https://todoist.com/help/articles/206432369
- Tasks.org desktop update (indent/outdent): https://tasks.org/blog/desktop-update
- OmniFocus outline: https://support.omnigroup.com/documentation/omnifocus/mac/4.3/en/the-outline
- Things checklists: https://culturedcode.com/things/support/articles/4001304
- Competitor opinion on flat lists: https://michael.team/flat
- Demand: GitHub issues #2657, #643, #4816, #9644, #7307, #11554 (read 2026-12-18)
- Code facts:
  - typia `createValidate` in v18.0.0 and v20.3.2 `validation-fn.ts`;
  - v18.0.0 `addSubTask` and `setCurrentTask` (`task.reducer.ts`);
  - `moveSubTask` guard and time recomputation (HEAD `task.reducer.ts`);
  - `handleDeleteTasks` in v18.0.0 vs HEAD (fix in #9929, first released in v18.22.0);
  - `restoreDeletedTask` in v18.0.0 and HEAD (no parent total recomputation);
  - `convertToSubTask` first released in v18.9.0;
  - `wontDoOn` precedent (`task.model.ts:162-170`, `time-preserving-task-snapshot.util.ts`, `plugin-bridge.service.ts`);
  - Codex reviews of revisions 2 and 3 (17 and 14 findings, file and line evidence).

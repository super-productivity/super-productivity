# Search — concept

Status: built and merged on `master` in #12393 (`f61ca8a836`, 2026-12-08, all
four phases of § 7), with the proposed answers to
open questions 1, 2 and 4; board scope (open question 3) is not built. The
`+project` / `#tag` tokens of § 5.6 were dropped in review: the chip covers the
asks, and the tokens took over queries such as `C#` or `c++`.
Mocks:
[Search concept mocks canvas](https://claude.ai/artifact/4AmCiAutfphafoB3stU3QY)
(private to the author; the desktop frame is interactive).

Search should answer one question fast: "where is that thing I wrote down?"
This concept keeps today's reach (tasks, notes, projects, tags, done, archived
and recently deleted) and keeps `Shift+F`. It changes how search opens, how it
matches, and how the results read.

## 1. Problem

What the code does today (`src/app/pages/search-page/`):

- **It is a page, not a step.** `Shift+F` routes to `/search`. The current view
  is torn down, and rebuilt when you leave, which costs time on a long task
  list. There is no keyboard way back (#7598). The page does not know which
  project you came from, so it cannot narrow to it (#11872, #7665).
- **Results are not keyboard-reachable.** The list items have click handlers
  only. You can type a query, but you cannot arrow to a result and press Enter.
  For a keyboard-first app, that is the biggest gap.
- **Matching is a single substring.** `searchText.includes(term)` on the
  lowercased title, notes and link URLs. `reunion` misses `réunion` (#11649).
  `report q3` misses "Q3 report" because the words are in a different order.
- **No ranking.** Results come out in source order: projects, tags, live tasks,
  notes, archived, deleted, capped at 50. A task whose title _is_ the query can
  sit below one that mentions the word in its notes.
- **Rows don't say which one.** Each row shows the title and a context chip.
  When the match is in the notes, you can't see why the row is there (#7076).
  Done and open tasks differ only by a strike-through, and neither shows a
  date (#6706).
- **Done tasks sit behind a checkbox.** "Include completed and archived tasks"
  is off by default. If only done tasks match, a message points at the
  checkbox. That is a dead end turned into a detour (2026-11 user survey).
- **Live results wait for the archive.** `combineLatest` includes the archive
  read, so the first results appear only after the archive is loaded from
  IndexedDB.
- **The arrival is easy to miss.** After a jump, the task gets a thin outline
  (#5476). Users report they overlook it (#9911).

## 2. Does it earn its place?

This is a polish of an existing building block, not a new feature. Demand,
checked 2026-12:

| Issue  | State  | 👍  | Ask                                                         |
| ------ | ------ | --- | ----------------------------------------------------------- |
| #547   | closed | 10  | Search feature (led to today's search)                      |
| #5757  | closed | 7   | Global search with shortcut, keyboard nav, filters, context |
| #5476  | closed | 6   | Better focus on the task after search                       |
| #5449  | closed | 5   | Search in the task list                                     |
| #11610 | open   | 2   | Search easier to reach on Android (answered: nav slot)      |
| #11872 | open   | 2   | Search within the current project                           |
| #5781  | open   | 2   | Search on the board                                         |
| #7665  | open   | 0   | Search only the current project                             |
| #7598  | open   | 0   | Esc leaves search                                           |
| #11649 | open   | 0   | Ignore accents                                              |
| #9911  | open   | 0   | Stronger highlight of the found task                        |
| #7076  | open   | 0   | Show where the term matched                                 |
| #4646  | open   | 1   | Fuzzy search                                                |

The [market scorecard](../market/scorecard.md) rates Organization (which
includes search) "Worse" than TickTick and Todoist. It is a must-not-lose-badly
dimension, so the goal is to close the distance, not to win it: no query
language, no saved searches (saved views already exist).

## 3. Prior art

Checked 2026-12 from vendor docs, not hands-on: Todoist (help, updated
2026-10), Linear, Things 3, Obsidian. TickTick's help center has no search
article.

| App      | Opens with                    | Form                    | Done tasks                             | Scope                                 | Typed filters                          | Empty state                 |
| -------- | ----------------------------- | ----------------------- | -------------------------------------- | ------------------------------------- | -------------------------------------- | --------------------------- |
| Todoist  | `/`, sidebar; phone: tab      | Search screen           | Separate step: "Search completed"      | Global, section tabs                  | Full filter syntax (`#Project`, `p1`…) | Recent searches and items   |
| Linear   | `/`; `Cmd+F` in a view        | Quick search menu       | Included, ranked last                  | Global, or the current view (`Cmd+F`) | `"exact"`, `@status`, issue IDs        | Recent searches and issues  |
| Things 3 | Start typing, `Cmd+F`; pull   | Quick Find popover      | "Continue Search" adds Logbook + notes | Global; also jumps to lists           | None                                   | Not stated                  |
| Obsidian | `Ctrl+O` switcher; `Ctrl+⇧+F` | Modal switcher; sidebar | `task-done:` operator                  | Vault; current note is separate       | Many operators                         | Recent notes / search terms |

**Take:**

- **A popover over the current view** (Things, Linear, Obsidian's switcher).
  Esc puts you back where you were.
- **Done work comes second, in one step** (Things' "Continue Search",
  Todoist's "Search completed tasks", Linear's ranking). No checkbox to tick
  before searching.
- **Arrow keys and Enter**, with the focus staying in the input (Obsidian's
  switcher, the WAI-ARIA combobox pattern).
- **Narrow to where you are** as an option (Linear's in-view search), not as a
  second search field in every list.
- **The tokens users already know.** Todoist reuses its add-task syntax for
  filters. Super Productivity's add-task bar already has `+project` and `#tag`.

**Deliberately don't:**

- **A query language** (Todoist, Obsidian). A parser, error states and
  translated syntax, for a problem that two tokens and a chip cover.
  Principle 2.
- **A command palette** (Todoist's and Linear's `Cmd+K` run actions too).
  Different intent, much larger surface. Principle 2.
- **Typo-tolerant fuzzy matching** (#4646). With notes in the haystack, letter
  subsequences match almost anything. Word-start matching in any order covers
  the common misses ("rep q3" → "Q3 report") without the noise.
- **Recent searches and items** in the empty state (Todoist, Linear,
  Obsidian). No user has asked, and it needs stored history. Revisit on
  demand.
- **Result-type tabs** (Todoist). Ranking and a short projects/tags block make
  them unnecessary at personal scale.

## 4. Goals and non-goals

Goals:

1. Open, find and land without leaving the keyboard: `Shift+F`, type, `↓`,
   `Enter`. Esc returns to where you were.
2. The thing you meant is in the top three results for the words you remember,
   in any order, with or without accents.
3. Each row says which one it is: where it lives, its state, and why it
   matched.
4. Done and archived work is one keystroke away, never a dead end.
5. Narrow to the current project or tag when you want to.

Non-goals: a query language, saved searches, date or estimate filters (saved
views cover those), searching inside issue providers (the add-task bar does
that), in-widget search (#10348), a new setting.

## 5. Design

### 5.1 Open in place

Search becomes a floating panel over the current view. It sits where the
add-task bar sits, so the app's two typing surfaces share one spot.

- **Entry points stay.** `Shift+F` (unchanged, still configurable), the side-nav
  item, and the configurable bottom-nav slot. The side nav already has `action`
  items and the bottom nav already has slots with an `onClick` (plugin slots),
  so neither needs a new mechanism. The slot id stays `search`, so saved slot
  choices keep working.
- **`/search` stays as a route** that opens the panel over the start page, so
  bookmarks and deep links keep working.
- **The view behind stays mounted.** No teardown, no rebuild, no lost scroll
  position.
- **Closing:** Esc, a click on the scrim, or picking a result. Closing without a
  pick returns focus to the element that had it (a focused task stays
  focused).
- **Surface:** the app's dialog surface, as every other dialog has it, per the
  [styling guide](../styling-guide.md). No component-local Material overrides.

### 5.2 Matching

One pure function, `search-match.util.ts`, with unit tests.

- **Normalize** both sides: lowercase, NFD, strip combining marks (`\p{M}`)
  except the kana voicing marks and the Cyrillic breve, then NFC. `reunion`
  finds `réunion` (#11649), while marks that spell another letter stay (`かぎ`
  is not `かき`, #12444). The haystack is normalized once per data change, not
  per keystroke.
- **Words in any order.** The query is split on whitespace; every word must
  match somewhere in the title, notes or link URLs. `tax receipt` finds
  "Receipt for 2026 taxes".
- **Same fields as today:** title, notes, link-attachment URLs; a deleted
  task's subtask titles; a note's content; project and tag titles.

### 5.3 Ranking

Matches are sorted, not listed by source. Tier first, then tie-breaks.

| Tier | Rule                                                                  |
| ---- | --------------------------------------------------------------------- |
| 1    | The title starts with the query                                       |
| 2    | Every word matches the start of a word in the title                   |
| 3    | Every word is in the title                                            |
| 4    | At least one word matches only in notes or links (row gets a snippet) |

Within each section (§ 5.5) the tier decides, then the most recently modified
(for done work: the most recently done) comes first.

- **Projects and tags** that match at a word start come first, as at most three
  compact rows ("Go to"), so #10223's "jump to a project" keeps working and a
  common word doesn't flood the top with every project.
- **Recently deleted** tasks keep their place at the end of the open results
  and keep their reserved slots (`MIN_DELETED_RESULTS`). The delete snack's
  promise ("Search still finds it for N days") stays true.

### 5.4 The result row

Two lines, three when a snippet is needed. No chips, no badges.

```text
○  Send Q3 report to Anna                          Tue
   ● Work › Quarterly close
```

- **Line 1:** a state glyph, the title with the matched words in medium
  weight (no colour highlight), and the due date or time, muted, on the
  right. Issue tasks keep their provider icon.
- **Line 2, muted:** the breadcrumb with a project-colour dot:
  `Folder › Project › Parent task`. This replaces today's context chip and
  separate parent breadcrumb.
- **State text, only when it is not "open":** `Done 3 Nov`,
  `Archived · done 12 Mar`, `Deleted`. Done rows are dimmed instead of
  struck through.
- **Snippet** (tier 4 only): one line of the notes around the first match,
  with the match in medium weight: “…check the tone **report** from last
  week…” (#7076).
- **Secondary actions on hover or on the active row only:** restore for deleted
  tasks, details for archived tasks (both exist today).

### 5.5 Done, archived and deleted

- Open matches come first. Done and archived matches follow behind one
  collapsed divider row, `Done and archived · 12`. `Enter` or a click expands
  it. The count is exact: everything is filtered before the cap.
- **When nothing open matches, the section opens by itself.** Searching for a
  finished task just works, with no message to read.
- This replaces the "Include completed and archived tasks" checkbox and the
  `NO_RESULTS_COMPLETED_HIDDEN` message. The checkbox was never persisted, so
  no saved preference is lost.

### 5.6 Scope

- Opened from a project or tag, the panel shows one chip before the input:
  `Everywhere`. Activating it switches to `In Work` (the current context) and
  back. Opened from Today, the planner or a board, there is no chip.
- **Default: Everywhere**, as today. See open question 1.
- **Keyboard:** `Backspace` at the start of the input widens to Everywhere
  again. (A `+Work` / `#home` token to pick any scope was built and dropped:
  see the status line.)
- This answers #11872 and #7665 without a search field in every list. Board
  scope (#5781) is open question 3.

### 5.7 Keyboard

The WAI-ARIA combobox pattern: the input keeps focus, `aria-activedescendant`
points at the active row, results are a `listbox`.

| Key       | Action                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `Shift+F` | Open (unchanged)                                                                                                                            |
| `↓` / `↑` | Move the active row; the first result is active as you type                                                                                 |
| `Enter`   | Go there: reveal and highlight a task, open a project or tag, open a note, restore a deleted task, open the worklog day of an archived task |
| `Esc`     | Close and return focus                                                                                                                      |

### 5.8 Empty state

Before typing, one muted line replaces today's large icon and sentence:
"Tasks, notes, projects and tags, including done work." On desktop it adds
`↑↓ ↵ Esc`. This is the moment the keys matter, and it disappears as soon as
you type.

### 5.9 Arrival

Enter closes the panel, navigates if needed, and the found task gets a tinted
fill (`color-mix` of `--c-primary` into the task background, as multi-select
uses) that fades out over about two seconds, instead of the thin outline
(#9911). With `prefers-reduced-motion`, the tint appears and disappears without
a fade. CSS only in `_task-base.scss`: no template or change-detection change
on the task component hot path.

### 5.10 Phones

- The panel goes full-screen: input at the top, results below, the scope chip
  under the input.
- It focuses the input on every device, as `DIALOG_AUTO_FOCUS_TYPING` does
  ([mobile dialog autofocus](2026-11-01-mobile-dialog-autofocus.md)), but
  targets the input rather than the back button before it: typing is the first
  step, so the keyboard should come up.
- Back closes it. Rows are at least 48 px tall.
- Entry stays the configurable bottom-nav slot (#11610 confirmed that is
  enough) and the side nav.

## 6. Cost

- **Persisted model, sync wire, plugin API: untouched.** No new actions, no new
  persisted fields, no setting. Nothing new is stored anywhere.
- **Translations:** new strings in `en.json` only; `INCLUDE_COMPLETED` and
  `NO_RESULTS_COMPLETED_HIDDEN` go away.
- **Code:** the page component becomes `features/search/` (panel component plus
  `search-match.util.ts`). The mapping code moves over as is. The task
  component gets one CSS rule change.
- **Performance:**
  - Per keystroke: O(items × words) substring checks on pre-normalized text,
    then a sort of the matches only.
  - Target: under 16 ms per keystroke with 20k tasks including the archive, on
    a mid-range laptop. Measure in the phase 1 PR.
  - The data streams are subscribed only while the panel is open, as today.
  - Live results no longer wait for the archive read: the archive joins with
    `startWith([])`.
  - Keeping the view mounted removes a full task-list rebuild per search.
- **Tests:** unit tests for the match util (accents, word order, tiers,
  snippet) and the panel. E2E: `Shift+F` → type → `↓` → `Enter` lands on and
  highlights the task; Esc restores focus; the done section opens when only
  done tasks match; the scope chip narrows to the project.

## 7. Phasing

Each step ships on its own.

1. **Match and rank.** `search-match.util.ts` in the existing page: accents,
   word order, tiers, the archive no longer blocking. Small, testable, no UI
   change. Closes #11649.
2. **The panel.** Overlay, keyboard, new rows with snippets, the done section,
   phones. Closes #7598 and #7076.
3. **Scope.** The context chip, then the `+project` / `#tag` tokens. Closes
   #11872 and #7665.
4. **Arrival.** The tinted fill. Independent; can ship first. Closes #9911.

#4646 (fuzzy): proposed to close as not planned, pointing at § 3.

## 8. Open questions

1. **Default scope inside a project.** Everywhere (today's behaviour, proposed)
   or the current project? #11872 asks for the project by default.
2. **A search button in the desktop header** (#5757; a comment on #11610). The
   proposal is no: the side nav and `Shift+F` reach it, and the header is
   crowded on narrow windows.
3. **Board scope** (#5781): narrow to the tasks a board's columns select, using
   its existing criteria? Later, if asked again.
4. **A second default key.** `/` opens search in Todoist and Linear and is free
   here. The proposal is no new default; `Shift+F` stays and is configurable.

## Sources

- Todoist, [Introduction to search](https://todoist.com/help/articles/introduction-to-search-fAfiDSAp), read 2026-12.
- Linear, [Search](https://linear.app/docs/search), read 2026-12.
- Things 3, [Quick Find support article](https://culturedcode.com/things/support/articles/2803584/), read 2026-12.
- Obsidian, [Search](https://obsidian.md/help/Plugins/Search) and [Quick switcher](https://obsidian.md/help/Plugins/Quick+switcher), read 2026-12.
- WAI-ARIA APG, [Combobox pattern](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/).

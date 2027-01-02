# MASTER BLUEPRINT: Flagship Task & Time OS (working title)

> Source of truth for WHAT to build and WHY. Pair it with `PROGRESS_LOG.md`, which records WHERE we are.
> Rename the app in D-001 when you pick a name. Until then, "the app" means this product.

---

## 0. How to use this document (read this first, every session)

**Start-of-session ritual for any AI assistant:**
1. Read §1 (North Star), §2 (Principles), and §3 (Tiers).
2. Read `PROGRESS_LOG.md` in full, especially "Current focus" and "Open decisions".
3. Read only the milestone you are working on in §12, plus the requirement rows it cites in §8.
4. State the milestone and the requirement IDs you will deliver in this session, then work.
5. Before ending, append a session entry to `PROGRESS_LOG.md` and update the status dashboard.

**Rules for working with AI on this project:**
- One milestone per session, or one sub-task inside a milestone. Never "build the app".
- Requirement IDs (`CAP-02`, `FOC-03`, ...) are permanent. Cite them in commits, tests, code comments, and log entries.
- A requirement is only done when its **Done when** test passes. "It compiles" is not done.
- If a decision is not recorded in §13 or the decisions log, stop and ask. Do not guess on anything that changes the user experience or the data model.
- Do not add features that are not in this blueprint. Put them in §14 (Parking Lot) instead.
- Spend the time on quality gates (§11), not on endless polish. Ship to yourself at M7.

**Status markers** (used in both files):
`[ ]` not started · `[~]` in progress · `[x]` done and verified · `[!]` blocked (reason in log) · `[-]` descoped (reason in log)

---

## 1. North Star

A calm, fast, keyboard-first system for tasks and time. It feels like a good physical tool, not a dashboard.

It should:
- **Capture anything in under two seconds** from any window, with no decision required.
- **Plan a day in about three minutes** and show honestly whether the day is possible.
- **Protect deep focus** with a tunnel-vision mode and a parking lot for stray thoughts.
- **Never make the user feel guilty** about a backlog. Old items fade to Someday instead of piling up.
- **Own no one's data.** Everything can be exported in open formats at any time, and export is never paywalled.

### What "flagship" means here (the quality bar)
- Every interaction responds within one frame (budget in §9). Nothing feels laggy, even on a five-year-old laptop.
- Every action is reachable from the keyboard alone and from the command palette.
- Works fully offline. AI and sync are enhancements, never requirements.
- Accessible: WCAG 2.2 AA, screen-reader labels, reduced-motion support, text scales to 200%.
- Motion and haptics are rich but always switchable off, and never block input.
- Polished empty states, error messages, and onboarding. No dead ends.

---

## 2. Product Principles (tie-breakers when two goals conflict)

1. **Capture is sacred.** Capturing a thought must never require a choice. Every optional field is skippable, and defaults are invisible.
2. **Calm over clever.** Quiet defaults. Automation is visible, explained, and reversible.
3. **Honest over flattering.** Capacity warnings and estimate calibration tell the truth, gently.
4. **Keyboard first, equal everywhere.** Mouse, touch, and pen are equal citizens, not afterthoughts.
5. **Local first, user owned.** The app works with no network. Data lives on the device in open formats.
6. **Delight through physics and detail, never at the cost of speed or access.** Every motion has a reduced-motion path.
7. **Deterministic core, optional intelligence.** The capture parser and scheduler are deterministic and offline. AI sits on top and is always optional.

---

## 3. Scope Tiers

Tiers decide order. A feature moves to a later tier only by a recorded decision (`D-xxx`), never silently.

| Tier | Release | Contents (module and requirement IDs in §8) |
|---|---|---|
| **T0** Foundation | Internal | Repo, data core, parser, tests, design tokens (M0 to M2) |
| **T1** Daily Driver | v0.1 (MVP, for you) | CAP-01, CAP-02, CAP-06; TSK-01 to 03, 05, 07; PLN-01, 03, 04, 05, 06; FOC-01 to 03; SYS-01 to 05; UX-01, 05; A11Y-01 to 04 |
| **T2** Intelligence | v0.5 | ENR-01 to 04; TSK-04 (Kanban, Eisenhower); TSK-06; HAB-01 to 04; RFL-01 to 03; NOT-01, 03; NOT-02 (one-way export); UX-02, 03, 04, 06, 09 (silent default) |
| **T3** Flagship | v1.0 | PLN-02 (calendar sync); CAP-03, 04, 05; FOC-04, 05; AI-01 to 05; RFL-04; NOT-02 (bidirectional); SYS-06, 07; UX-07, 08 (Android); TSK-04 (Gantt) |
| **T4** Stretch | Later | Linux and Windows haptic hardware (UX-08 non-Android); Xbox/DualSense; multi-device CRDT sync if not in T3 |

**Descope order if time runs short:** T4 first, then parts of T3 (email forwarding CAP-04 and voice CAP-03 are the most expensive), then T2 polish. Never descope the T1 quality gates.

---

## 4. Spec Ambiguities (resolve before the affected milestone)

| ID | Issue | Proposed resolution | Needed by |
|---|---|---|---|
| D-004 | `@` is used for both cognitive load (`@deep`) and context (`@calls`, `@errands`). | Keep `@` for cognitive load, as in the spec. Move contexts to `%`: `%calls`, `%errands`. | M2 |
| D-010 | `tomorrow` (due) and `by Friday` (hard deadline) are easy to confuse. | `due` means "plan to do it on this day". `deadline` means "must be finished by this moment". The UI shows deadlines in red. | M2 |
| D-011 | `~` means duration in capture (`~45m`) but NOT in queries (`~<30m`). | Two separate grammars: capture and query. Never shared. Document both in §7. | M2 |
| D-012 | "Cognitive load on every task" adds friction to capture. | Load is optional and defaults to empty. The auto-scheduler treats empty as shallow. | M8 |
| D-013 | "Locked appointments" is not defined. | Locked = any external calendar event, plus any block the user pins with a lock icon. Rebalance never moves them. | M5 |
| D-014 | Flowmodoro break length is not defined. | Break = focused minutes ÷ 5, capped at 30 minutes, user-adjustable. | M6 |
| D-015 | Capacity "free hours" is not defined. | Free = gaps between events inside working hours (default 09:00 to 18:00, configurable), minus buffers. Load = sum of estimates of open scheduled tasks. | M5 |
| D-016 | Binaural beats are marketed as brain-state tools. | Ship them as labelled ambient presets with no health or performance claims anywhere in the UI or copy. | T3 |
| D-017 | Source typo: "tAhreshold" in Rubber-Band Swipe. | Read it as "threshold". No action needed beyond the spec note. | n/a |

---

## 5. Architecture (proposed defaults. Confirm in D-002 and D-003)

**Shell and runtime:** Tauri 2. A Rust core owns storage, file system, keychain, scheduling, and OS hooks. The UI is a web front end in the WebView. Electron is rejected because the spec requires a minimal RAM footprint.

**UI:** TypeScript, React, and Vite. Design tokens are CSS custom properties, so themes are just token swaps. Prefer a small number of well-known libraries over many tiny ones.

**Storage:** SQLite, managed by the Rust core. Every mutation writes one row to an append-only `events` table. Journal, calibration, analytics, and undo are all built from this log.

**Capture parser:** A hand-written tokenizer and parser, written as a pure module with no I/O. It runs inside the UI for instant preview and again in the core when saving. It has golden-file tests (§7). **No LLM is in the capture path.** Capture must work offline and instantly.

**Command system:** A single action registry. Every action (create, schedule, start timer, change theme) is registered once with an ID, a label, an optional shortcut, and a handler. The command palette and the keymap both read from this registry. A test fails if any action lacks a palette entry.

**Recurrence:** An RFC 5545 RRULE subset for calendar-style recurrence, plus a "N days after completion" mode. Covered by property tests.

**Sync (T3, needs ADR):** Start local only. When sync is needed, evaluate an operation log versus a CRDT library (Automerge or Yjs) in an ADR before coding. End-to-end encryption is required if a server is involved.

**Calendars (T3):** Google Calendar via OAuth and its API. Outlook via Microsoft Graph. Apple and generic calendars via CalDAV. Sync is two-way with a visible conflict policy: external wins by default, with undo.

**AI (T3):** A provider adapter interface with implementations for OpenAI, Anthropic, Gemini, OpenRouter, Groq, and Ollama over local HTTP. API keys are stored only in the OS keychain, never in the database or exports. Every AI action shows a preview before it changes data.

**Android (T3):** Decide in D-003 between a native Kotlin app (recommended for widgets, haptics, and notifications) and Tauri mobile. Both share the same data format and the same parser tests.

**Testing stack:**
- Core (Rust): `cargo test`, plus property tests for recurrence and the query grammar.
- Parser: golden-file tests, run in both TypeScript and Rust with the same fixtures.
- UI: Vitest for components, Playwright for end-to-end keyboard flows.
- Accessibility: automated axe checks in CI, plus a manual screen-reader pass per milestone.
- Performance: a benchmark harness that measures the budgets in §9.

**CI:** GitHub Actions matrix across Linux, Windows, and macOS. Runs lint, typecheck, unit tests, golden tests, e2e tests, and the a11y scan.

---

## 6. Domain Model (sketch. Refine in M1 and record changes in the log)

- **Task**: id, title, notes (Markdown), status (`inbox` | `active` | `waiting` | `someday` | `done` | `archived`), project_id, parent_id, due_at, deadline_at, estimate_min, load (`deep` | `creative` | `shallow` | `physical` | null), priority (1 to 4, null = none), context (`calls`, `errands`, and so on), recurrence, created_at, completed_at, inbox_entered_at, raw_input (original capture text, kept for undo).
- **ChecklistItem**: id, task_id, text, done, position.
- **Dependency**: task_id, blocked_by_task_id.
- **Project**: id, name, colour, default_view, archived.
- **Goal / Milestone / Pillar**: a hierarchy for OKR threading (TSK-06). Pillar colour drives the colour bar.
- **Block**: id, task_id or habit_id, start, end, locked (bool), source (`manual` | `auto` | `external`).
- **EnergyWindow**: id, kind (`peak` | `dip` | `recovery`), start_time, end_time, weekday_mask.
- **Habit / HabitLog**: kind (`check` | `numeric` | `boolean`), target, unit, log date, value.
- **Routine**: ordered list of habit IDs with per-step timers.
- **FocusSession**: task_id, mode, started_at, pauses (array), ended_at, actual_minutes.
- **Reflection**: date, energy (1 to 5), mood (optional), text.
- **JournalEntry**: date, generated events (from the events log).
- **Event**: id, at, kind, subject_id, payload. Append-only.
- **Settings**: key, value. Themes, keymap overrides, working hours, decay threshold, and so on.

---

## 7. Capture Grammar (CAP-02). Deterministic, offline, tested

Each token is stripped from the title. Unrecognised text stays in the title. The user can always see the parse before saving, and every parse can be undone.

| Token | Meaning | Examples |
|---|---|---|
| `today`, `tomorrow`, weekday names | due date | `tomorrow`, `Tue` |
| `in N days/weeks` | due date | `in 3 days` |
| ISO date | due date | `2027-01-05` |
| `by <date>` | hard deadline | `by Friday` |
| `~<n>m`, `~<n>h`, `~<n>h<m>m` | estimate | `~45m`, `~1h30m` |
| `@deep`, `@creative`, `@shallow`, `@physical` | cognitive load (D-004) | `@deep` |
| `%<name>` | context (D-004, proposed) | `%calls` |
| `#<name>` | project | `#ECE` |
| `!1` to `!4` | priority (1 is highest) | `!2` |
| `every <pattern>` | recurrence | `every 2nd Tuesday`, `every day` |
| `<n> days after completion` | recurrence, relative | `3 days after completion` |

**Rules:**
- Project tokens fuzzy-match existing projects. If there is no match, show "Create project ECE?" in the preview. Never create silently.
- If two tokens conflict (for example, two priorities), the last one wins and the preview says so.
- The parser never deletes characters it does not recognise.
- Preview updates within one frame of typing.

**Example:**
```
Email Prof Ray about lab slot tomorrow ~15m @shallow #ECE !2
```
Parses to:
- title: `Email Prof Ray about lab slot`
- due: tomorrow
- estimate: 15 minutes
- load: shallow
- project: ECE
- priority: 2

**Golden test minimum:** 50 cases in `tests/golden/capture.json`, covering every token, every conflict rule, unicode titles, and at least 10 adversarial inputs (for example `~` alone, `#` alone, `every` with nothing after it).

**Query grammar (SYS/TSK-05):**
```
(@deep & ~<30m & !1) | due:today
```
Operators: `~` NOT (highest precedence), `&` AND, `|` OR, parentheses for grouping. Field filters: `due:`, `deadline:`, `project:`, `status:`, `tag:`.

---

## 8. Requirements (by module)

Each row: **ID** · requirement · **Done when** (the test that proves it). Tier in brackets.

### 8.1 M1. Frictionless Capture (CAP)

| ID | Requirement | Done when |
|---|---|---|
| CAP-01 [T1] | Global hotkey opens a floating Spotlight-style capture bar over any window on Linux, Windows, and (via quick-capture tile) Android. | Bar appears in under 150 ms on X11, Windows, and GNOME/KDE Wayland via the documented portal. Esc dismisses, Enter saves and closes. Limitations on Wayland are documented in the README. |
| CAP-02 [T1] | Real-time inline NLP parsing per §7. | Golden suite passes in both languages. Preview updates within one frame. |
| CAP-03 [T3] | Voice brain-dump: hold mic, transcribe, split into separate tagged tasks with estimates. | A 60-second ramble yields a review list before saving. User can edit, merge, or delete each item. Works with BYOK cloud STT or local Whisper. |
| CAP-04 [T3] | Inbound email address per user. Parses forwarded mail, strips signatures, summarises the action, links the original thread. | Forwarded test email creates one task with a summary and link. Body is not stored unless the user opts in. Address can be rotated or revoked. Infra decided in D-006. |
| CAP-05 [T3] | Android Share Sheet and browser extension. | Shared URL or text creates a task with the title and link. |
| CAP-06 [T1] | Inbox decay: tasks untouched for N days (default 14) move to Someday. | Moved items appear in Someday with a count, not a red badge. Nothing is deleted. Threshold is configurable, including "never". |

### 8.2 M2. Task Architecture (TSK)

| ID | Requirement | Done when |
|---|---|---|
| TSK-01 [T1] | Lightweight checklists inside a task. | Add, reorder, check, and delete items by keyboard. Checklist progress shows on the card. |
| TSK-02 [T1] | Subtasks with their own due date, estimate, and calendar block. Unlimited nesting. | Nested depth of 10 renders and works. Collapsing a parent hides children without changing their state. |
| TSK-03 [T1] | "Blocked by" dependencies. Blocked tasks stay hidden from the Focus list until prerequisites are done. The next physical action surfaces automatically. | Completing task A reveals task B in Focus in the same frame. Cycles are rejected with a clear message. |
| TSK-04 [T2/T3] | Views per project: List (T1), Kanban and Eisenhower 2x2 (T2), Gantt timeline with dependencies (T3). | Switching views keeps selection and filters. Gantt respects dependencies. |
| TSK-05 [T1] | Saved queries with the boolean grammar in §7. | Saved query appears in the sidebar and updates live. Invalid query shows the error position. |
| TSK-06 [T2] | OKR threading: task to milestone to quarterly goal. Pillar colour bar on each task. | Any task can be linked up the chain. Pillar colour shows on the card and in the filter. |
| TSK-07 [T1] | Recurrence: calendar RRULE subset plus "after completion". | Property tests pass. Completing a "3 days after completion" task schedules the next from the completion date. |

### 8.3 M3. Daily Planning (PLN)

| ID | Requirement | Done when |
|---|---|---|
| PLN-01 [T1] | Three-step morning ritual, full screen. (a) Review yesterday: roll over or archive, guilt-free. (b) Pick one Main Highlight and up to three Must-Dos. (c) Drag the chosen tasks onto the timeline. | Completable in under three minutes on a timed run. Every step skippable. Resumable after a restart. |
| PLN-02 [T3] | Two-way calendar sync with Google, Outlook, and CalDAV (D-013 for locks). | Move an event here and Google shows it within 30 seconds. External invite blocks the slot. Conflict policy visible, with undo. |
| PLN-03 [T1] | Live capacity meter comparing task estimates to free hours (D-015). | Example reproduces: 4.5 hours free with 7 hours scheduled shows the warning "You have 4.5 hours free, but scheduled 7 hours of tasks". Warning appears before the user commits. |
| PLN-04 [T1] | Auto-buffer of 5 to 15 minutes (configurable) after deep blocks and back-to-back meetings. | Buffers appear as faint, non-blocking space. They never overwrite a locked block. |
| PLN-05 [T1] | One-click "Rebalance My Day". Shifts flexible blocks into open afternoon slots. | Locked blocks are byte-identical before and after. One undo restores the previous layout. |
| PLN-06 [T1] | Blocks snap to 15-minute grid lines with a visible guide. | Snap is exact. Holding Alt disables snap. |

### 8.4 M4. Energy Intelligence (ENR, T2)

| ID | Requirement | Done when |
|---|---|---|
| ENR-01 | User defines peak, dip, and recovery windows, per weekday. | Windows render on the timeline as soft background bands. |
| ENR-02 | Optional cognitive-load tag (D-012). | Leaving it empty never blocks saving. Empty counts as shallow for scheduling. |
| ENR-03 | Energy-matched auto-scheduler. Deep and creative tasks go to peak windows. Shallow tasks go to dips. | Each placement shows a one-line reason. User can override, and the override sticks. |
| ENR-04 | Context batching. Groups micro-tasks with the same context into a 30-minute Batch Block suggestion. | Suggestion appears only when at least two matching tasks exist. Accepting it creates one block. |

### 8.5 M5. Focus (FOC)

| ID | Requirement | Done when |
|---|---|---|
| FOC-01 [T1] | Tunnel-vision HUD: dark canvas, only the active task, its subtasks, a progress ring, and a countdown. | Entering and exiting takes under 300 ms. Esc exits at any time. Screen reader announces the remaining time every five minutes. |
| FOC-02 [T1] | Three timer modes: Pomodoro 25/5, Flowmodoro (D-014), and strict countdown. Timer state is timestamp-based. | Timer survives app restart, sleep, and clock changes within 1 second accuracy. |
| FOC-03 [T1] | Parking lot: press P to open a tiny overlay. Text goes to Inbox. Overlay vanishes and the timer keeps running. | Round trip under two seconds. Timer elapsed time is unaffected. |
| FOC-04 [T3] | Offline soundscapes: brown noise, rain, coffee shop, and labelled binaural presets (D-016). Fade in and out over two seconds. | Audio starts within 100 ms. No network calls. Fade is audible and smooth. No health or performance claims in any copy. |
| FOC-05 [T3] | App and website blocker via a companion browser extension first. Native OS hooks later. Mutes notifications at the start of a deep block. | Listed sites blocked within one second of a deep block starting. Unblock is one click and logged. |

### 8.6 M6. Habits (HAB, T2)

| ID | Requirement | Done when |
|---|---|---|
| HAB-01 | Habits sit on the same timeline as tasks and can be dragged onto it. | Dragging a habit creates a block. Completing it logs the habit. |
| HAB-02 | Routine blocks: grouped habits with a step-by-step guided timer. | Each step advances with one key. Skipping a step records it as skipped. |
| HAB-03 | Forgiving consistency score over 30 days. Earned Streak Shields cover sick days and travel. | A single missed day lowers the score but never resets it to zero. Shields are listed and spent explicitly. |
| HAB-04 | Boolean habits (Meditate: Done) and numeric habits (Water 2.5 / 3.0 L). | Numeric progress shows as a bar. Units are configurable. |

### 8.7 M7. AI Co-Pilot (AI, T3)

| ID | Requirement | Done when |
|---|---|---|
| AI-01 | Magic Task Decomposer: split a vague task into 3 to 7 verb-first steps with estimates. | User edits the steps before accepting. Nothing is created until accepted. |
| AI-02 | "2-Minute Starter" prompt after a task is rescheduled three or more times. | Suggests one tiny first step. Dismissable. Never applied automatically. |
| AI-03 | BYOK providers plus local Ollama. | Keys stored only in the OS keychain. "Test connection" button. Keys absent from exports and database dumps (test by grep). |
| AI-04 | Natural-language schedule commands, e.g. "Move all my non-urgent tasks from today to Friday afternoon". | Shows a diff preview of every change before applying. Applied as one undoable operation. |
| AI-05 | Graceful degradation. | With AI disabled or offline, every non-AI feature works and AI buttons are hidden, not broken. |

### 8.8 M8. Shutdown & Calibration (RFL)

| ID | Requirement | Done when |
|---|---|---|
| RFL-01 [T2] | Evening shutdown ritual at a user-set time: celebrates completions, asks for one sentence and an energy check, previews tomorrow's first task, then enters Rest Mode. | Completable in under two minutes. Rest Mode hides all task counts. |
| RFL-02 [T2] | Estimate-vs-actual calibration by tag and load. Shows only after at least 10 timed tasks. Phrased as "you tend to…", never as a judgement. | Example reproduces: "You underestimate coding tasks by 35%". Hidden below the threshold. |
| RFL-03 [T2] | Weekly Deep vs Shallow ratio, by project and by time of day. | Totals match the event log exactly (test by recomputing from raw events). |
| RFL-04 [T3] | Timesheet export to CSV and PDF, filtered by project or tag. | Totals in the PDF match the CSV to the minute. |

### 8.9 M9. Knowledge & Notes (NOT)

| ID | Requirement | Done when |
|---|---|---|
| NOT-01 [T2] | Markdown scratchpad per task: code highlighting, tables, KaTeX math, local images. | Rendering matches the CommonMark and GFM test suites for the supported subset. Images stored locally. |
| NOT-02 [T2/T3] | Plain Markdown vault. One-way export (T2), then bidirectional with conflict copies (T3). | Export produces one .md file per task and per daily note. Conflicts create a copy and never overwrite. |
| NOT-03 [T2] | Daily note auto-logs focus start, pause, and completion with timestamps. | Every focus event in the log appears in the daily note exactly once. |

### 8.10 M10. System, Speed, UX (SYS)

| ID | Requirement | Done when |
|---|---|---|
| SYS-01 [T1] | Local-first engine. Every keystroke, filter, and drag responds within one frame. Full offline use. | Budgets in §9 pass on the reference machine. Airplane-mode test passes every milestone. |
| SYS-02 [T1] | Command palette (Cmd/Ctrl+K) reaches every action. | Test: every registered action appears in the palette. |
| SYS-03 [T1] | Vim-style single keys: j/k, t (today), s (schedule), f (focus). User-remappable. Conflicts flagged. | Remapping persists across restart. Conflicting bindings show a warning. |
| SYS-04 [T1] | Themes: OLED black, warm paper or night-light, high-contrast E-ink, custom accent colour. | All four pass the contrast checks in A11Y-01. |
| SYS-05 [T1] | One-click export of everything to JSON, CSV, and Markdown. Restore from JSON. Optional scheduled local backups. | Round-trip test: export, wipe, restore, and the data is byte-equivalent in JSON. Export is never paywalled. |
| SYS-06 [T3] | Android app with home-screen widgets: Today list, live timer notification, quick-capture button. | Widgets update within 60 seconds of a change. |
| SYS-07 [T3] | Optional end-to-end encrypted sync (ADR required first). | Server sees only ciphertext (verified by test). Two devices converge after offline edits. |

### 8.11 M11. Tactile Design & Haptics (UX)

| ID | Requirement | Done when |
|---|---|---|
| UX-01 [T1] | Mechanical-switch checkboxes: inner bevel, top highlight, 2 px press (translateY(2px)) with shadow compression. | Visual snapshot test. Reduced-motion: colour change only, no transform. |
| UX-02 [T2] | Rotary focus dial, set by mouse wheel, keyboard arrows, or touch drag. | Screen reader announces the value. Each detent plays a tick if sound is on. |
| UX-03 [T2] | Card physics: drag lifts the card with larger shadow, tilts up to 1.5° by velocity, springs into the slot. | Tilt never exceeds 1.5°. Frame time stays within budget during drag. |
| UX-04 [T2] | Recessed wells for Inbox, Parking Lot, and Completed. | Contrast of well edge meets A11Y-01 in every theme. |
| UX-05 [T1] | Completion sequence: ink fill, left-to-right strikethrough, settle. | Total under 400 ms. Reduced-motion: instant state change. |
| UX-06 [T2] | Capacity liquid gauge: sloshes, shifts colour from calm blue to warm amber near capacity. | Colour is never the only signal (text value also shown). Reduced-motion: static bar. |
| UX-07 [T3] | Rubber-band swipe on touch for quick actions. | Reveal and snap-back feel consistent at 60 and 120 fps. |
| UX-08 [T3/T4] | Haptics: Android VibrationEffect and HapticFeedbackConstants (T3). Windows SimpleHapticsController and Linux evdev or ff-memless (T4). | Every haptic event has its own toggle. Off by default on desktop. |
| UX-09 [T2] | Foley sounds: Mechanical Keycaps, Fountain Pen, Soft Wood, or Silent at -24 dB with pitch randomisation. | Latency under 10 ms on the reference machine. Default is Silent. |

### 8.12 Cross-cutting Accessibility (A11Y)

| ID | Requirement | Done when |
|---|---|---|
| A11Y-01 [T1] | WCAG 2.2 AA contrast in every theme. | Automated check in CI for all four themes. |
| A11Y-02 [T1] | Every control has an accessible name. Focus is always visible. | axe scan returns zero serious or critical violations. |
| A11Y-03 [T1] | Respects the OS reduced-motion setting, plus an in-app override. | Every animation in §8.11 has a reduced path, tested. |
| A11Y-04 [T1] | Text scales to 200% without loss of function. | Visual test at 200% on the main screens. |

---

## 9. Non-Functional Requirements

**Performance budgets** (reference machine: a mid-range laptop from about five years ago, defined in D-018):

| Metric | Budget |
|---|---|
| Keystroke to screen, any text field | under 16 ms, p95 |
| Filter or view switch, 5,000 tasks | under 100 ms |
| Drag frame time | under 16 ms, p95 |
| Cold start to usable (desktop) | under 1.5 s |
| Capture bar appears | under 150 ms |
| Timer tick drift | under 1 s per hour |
| Idle RAM (desktop) | under 200 MB |
| Bundle size (UI, gzipped) | under 1.5 MB, excluding fonts |

**Privacy and security:**
- Telemetry is off by default. No third-party analytics in v0.x.
- Any opt-in telemetry is documented and excludes task content.
- AI requests send only the text the user explicitly selects.
- Keys live only in the OS keychain.
- Optional at-rest encryption for the local database, with a clear recovery warning.
- Privacy policy written before any public release (M13).

**Reliability:**
- Migrations are versioned and tested both up and down.
- Auto-save is continuous. No "save" button exists.
- Every destructive action goes through the event log, so it can be undone.

---

## 10. Design System

**Visual direction:** "Physical index cards resting on a recessed grid." Warm neutrals, generous spacing, soft depth, and crisp type. Skeuomorphism is used for controls (switches, dials, wells) and never for text or content.

**Tokens (define in M0, never hard-code values):**
- Spacing: 4 px base, with 8 px steps for layout.
- Type scale: a modular scale with a base of 16 px. Two families maximum: one for UI, one for monospace.
- Elevation: four levels (flat, card, lifted, modal).
- Motion: spring presets (`snappy`, `settle`, `gentle`) and durations. Every preset has a reduced-motion equivalent.
- Colour: semantic roles (`surface`, `surface-recessed`, `text-primary`, `accent`, `warning`, `danger`, `pillar-1` to `pillar-6`). Four themes map roles to values.

**Process:** Use the `frontend-design` skill for new screens, and the `dataviz` skill for any chart (M8 and beyond). Review every screen in all four themes and at 200% text before marking a UI requirement done.

---

## 11. Quality Gates

**Per requirement (Definition of Done):**
- [ ] Implemented, with the requirement ID cited in code or tests.
- [ ] Unit tests cover the logic. Golden tests cover parsing and recurrence.
- [ ] Reachable from keyboard, and listed in the command palette if it is an action.
- [ ] Axe scan clean on any new screen.
- [ ] Reduced-motion path exists for any animation.
- [ ] Hot-path performance checked against §9 if it touches input, rendering, or the data layer.
- [ ] Event log entries exist for any data change.
- [ ] Log entry written in `PROGRESS_LOG.md`.

**Per milestone:**
- [ ] The milestone's demo script (in §12) is run end to end, and the result is recorded in the log.
- [ ] Airplane-mode test passes.
- [ ] No open `[!]` items in scope.

**Per release:**
- [ ] Full e2e suite, a11y scan, and performance benchmark pass on Linux, Windows, and macOS.
- [ ] Data round-trip export and restore test passes.
- [ ] Changelog written.

**Verification step:** Before marking anything `[x]`, re-run the test. Do not rely on an earlier run.

---

## 12. Milestones

Each milestone lists its goal, requirements, and a **demo script**. The demo is the acceptance test for the milestone.

### M0. Setup
- **Goal:** A working skeleton that builds and tests on all three platforms.
- **Scope:** Repo layout (§15), Tauri plus React scaffold, lint, typecheck, test runners, CI matrix, ADR folder, design-token stub, empty settings store.
- **Demo:** `dev`, `test`, and `build` all pass in CI on Linux, Windows, and macOS. The window opens and shows the app name.

### M1. Data Core
- **Goal:** Durable, versioned storage with an event log.
- **Scope:** §6 schema as migrations, repository layer, event log, JSON export and import, base of SYS-05.
- **Demo:** Create 1,000 tasks, export, wipe, restore. Byte-equivalent JSON. Migration down and up test passes.

### M2. Grammar
- **Goal:** Capture parser and query parser, both tested.
- **Scope:** CAP-02 and TSK-05 grammars (§7), resolve D-004, D-010, D-011. Golden suites in TypeScript and Rust.
- **Demo:** 50 or more golden cases pass in both languages. Live preview component shows the parse for any input.

### M3. Capture
- **Goal:** Capture from anywhere.
- **Scope:** CAP-01 (X11 and Windows first, Wayland through the portal, limits documented), CAP-06 decay, Inbox view.
- **Demo:** From a background app, press the hotkey, type a sentence with tokens, press Enter. Task appears in Inbox with parsed fields. Task untouched for 14 simulated days moves to Someday.

### M4. Tasks & Projects
- **Goal:** Manage work without a mouse.
- **Scope:** TSK-01, 02, 03, 05, 07; List view; action registry; command palette (SYS-02); keymap (SYS-03).
- **Demo:** Create a project, add a nested subtask with a checklist, block task B on task A, complete A, see B surface in Focus. Save a query and watch it update live. Every step done by keyboard only.

### M5. Planning
- **Goal:** A day that honestly fits.
- **Scope:** PLN-01, 03, 04, 05, 06; Day timeline; manual blocks; locks (D-013); capacity meter (D-015).
- **Demo:** Run the morning ritual. Build a deliberately overbooked day and see the warning. Rebalance and confirm locked blocks are untouched. Undo restores the previous layout.

### M6. Focus
- **Goal:** Deep work with no friction.
- **Scope:** FOC-01, 02, 03; FocusSession and event logging.
- **Demo:** Start a 25-minute Pomodoro on a task. Press P, park a thought, return. Quit the app mid-session, relaunch, and confirm the timer resumed with correct elapsed time.

### M7. Alpha (v0.1, MVP for personal use)
- **Goal:** Use it daily. Stabilise. Hit budgets.
- **Scope:** T1 remaining items (SYS-01, 04, 05; UX-01, 05; A11Y-01 to 04). Performance tuning, a11y audit, bug bash.
- **Demo:** Use it for five consecutive working days. Log every friction point in `PROGRESS_LOG.md`. All T1 gates pass. Tag `v0.1`.

### M8. Intelligence (v0.5)
- **Goal:** The app understands your energy.
- **Scope:** ENR-01 to 04; TSK-04 Kanban and Eisenhower; TSK-06; HAB-01 to 04; RFL-01 to 03; NOT-01, NOT-03, NOT-02 one-way; UX-02, 03, 04, 06, 09.
- **Demo:** Set energy windows. Auto-schedule a backlog and confirm deep tasks land in peak windows with reasons shown. Complete a shutdown ritual. See calibration after ten timed tasks.

### M9. Calendars & Vault (T3, part 1)
- **Goal:** Your real calendar lives inside the app.
- **Scope:** PLN-02 (Google first, then Outlook and CalDAV), NOT-02 bidirectional, TSK-04 Gantt, RFL-04.
- **Demo:** Move an event in the app and see it in Google within 30 seconds. Accept an external invite and watch it block a slot. Edit a task in the vault file and see the change in the app.

### M10. Mobile & Capture Reach (T3, part 2)
- **Goal:** Capture and focus from the phone and the OS share sheet.
- **Scope:** Android app (D-003), SYS-06 widgets, CAP-05 share sheet, UX-07, UX-08 Android haptics, CAP-03 voice, CAP-04 email (after D-006 infra decision).
- **Demo:** Share a link from Chrome on Android. Dictate three tasks by voice and review them. Forward an email and see the task appear.

### M11. AI & Sensory Polish (T3, part 3)
- **Goal:** The intelligence layer and the tactile feel.
- **Scope:** AI-01 to 05 with BYOK and Ollama; FOC-04 soundscapes; FOC-05 blocker extension; UX-08 desktop haptics where hardware supports it; full motion pass; onboarding.
- **Demo:** Decompose a vague task and edit the steps. Run a natural-language move and review the diff. Disable AI and confirm everything still works. Run a full deep-work session with soundscape and blocker.

### M12. Sync (gated on ADR)
- **Goal:** Optional encrypted sync across devices.
- **Scope:** SYS-07 only, after ADR on sync strategy and hosting.
- **Demo:** Two devices go offline, make conflicting edits, come back online, and converge. Server storage contains only ciphertext.

### M13. Release Hardening
- **Goal:** Shippable.
- **Scope:** Code signing, auto-updates, README, docs, privacy policy, accessibility statement, performance benchmark, store listings, changelog.
- **Demo:** Clean install on each OS, from the release artifact, with no dev tooling. Full e2e suite green.

---

## 13. Open Decisions

| ID | Decision | Options | Recommendation | Needed by |
|---|---|---|---|---|
| D-001 | App name | Any | Choose before M0 so repo and assets match | M0 |
| D-002 | Stack | Tauri + React vs Electron + React vs native per OS | Tauri 2 + React + SQLite | M0 |
| D-003 | Android approach | Native Kotlin vs Tauri mobile | Native Kotlin for widgets and haptics | M10 |
| D-004 | Context syntax | `%ctx` vs `#ctx` vs `>ctx` | `%ctx` | M2 |
| D-005 | Sync model | Op-log vs Automerge vs Yjs | Decide in ADR before M12 | M12 |
| D-006 | Email forwarding infra | Hosted SMTP inbound vs provider API | Provider inbound webhook, evaluate cost and privacy | M10 |
| D-007 | Licence and monetisation | Open source, freemium, one-time purchase | Must be compatible with "export is never paywalled" | M13 |
| D-008 | Haptic hardware scope | Linux and Windows hardware list | Defer until T4 | T4 |
| D-009 | Cognitive-load requirement | Required vs optional | Optional (D-012) | M8 |
| D-010 | Due vs deadline semantics | See §4 | Proposed in §4 | M2 |
| D-011 | Capture vs query grammar | See §4 | Two grammars | M2 |
| D-012 | Empty load handling | See §4 | Treat empty as shallow | M8 |
| D-013 | Definition of "locked" | See §4 | External events plus pinned blocks | M5 |
| D-014 | Flowmodoro break formula | See §4 | Focused minutes ÷ 5, capped at 30 | M6 |
| D-015 | Capacity calculation | See §4 | Working hours 09:00 to 18:00, configurable | M5 |
| D-016 | Binaural beat framing | See §4 | Labelled ambience, no claims | T3 |
| D-018 | Reference machine for performance budgets | Name a specific machine | Record it once chosen | M7 |

---

## 14. Risks and Parking Lot

**Risks:**

| Risk | Mitigation |
|---|---|
| Scope is roughly five products. Scope creep will stall the project. | Tiers in §3. Only features in the current milestone are built. Extras go to the parking lot. |
| Global hotkeys on Wayland are not standardised. | Use the desktop portal where available. Document limits. Offer an in-app capture window as fallback. |
| Google OAuth verification takes time. | Start the verification paperwork at the start of M9, not at the end. |
| Animation performance on low-end hardware. | Budgets in §9 checked each milestone. Reduced-motion path for everything. |
| AI-generated code drifts from the spec. | One milestone per session. Requirement IDs in tests. ADRs for decisions. Log every session. |
| Perfectionism stalls the "flagship" goal. | Ship v0.1 to yourself at M7. Quality comes from the gates in §11, not from endless polish. |
| Privacy incidents with calendar and email data. | Least-privilege OAuth scopes. Opt-in content storage. Written privacy policy before release. |

**Parking lot** (ideas not in scope. Review at the end of each tier):
- Shared projects with other people.
- Web app version.
- Integrations with Todoist, Notion, or Linear (import only, as a first step).
- Pomodoro statistics by time of day beyond RFL-03.

---

## 15. Conventions

**Repo layout:**
```
/docs/
  MASTER_BLUEPRINT.md
  PROGRESS_LOG.md
  adr/NNNN-title.md          # one ADR per architectural decision
/core/                        # Rust: storage, recurrence, scheduling, OS hooks
/ui/                          # TypeScript: React front end
/shared/grammar/              # parser fixtures used by both languages
  golden/capture.json
  golden/query.json
/tests/e2e/                   # Playwright keyboard flows
/assets/                      # icons, sounds, fonts (licensed)
```

**Commits:** Conventional Commits with the requirement ID in the subject or body, for example `feat(parser): CAP-02 support ~duration tokens`. One requirement per commit where practical.

**Branches:** One branch per milestone (`m04-tasks`). Merge only when the demo script passes.

**Naming:** Requirement IDs are stable. Rename a requirement only by recording the change in `PROGRESS_LOG.md` under "Spec changes".

**Decisions:** Any decision that changes data shape, architecture, or user experience gets an ADR in `/docs/adr/` and an entry in the decisions log.

**Secrets:** Never committed. `.env` files are gitignored. API keys are only ever read from the OS keychain at runtime.

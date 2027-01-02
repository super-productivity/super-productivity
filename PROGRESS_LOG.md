# PROGRESS LOG

> Read at the start of every session. Append an entry at the end of every session.
> Companion to `MASTER_BLUEPRINT.md`. Keep entries short and factual. Link requirement IDs (`CAP-02`, `FOC-03`).

---

## Status Dashboard

Markers: `[ ]` not started · `[~]` in progress · `[x]` done and verified · `[!]` blocked · `[-]` descoped

| Milestone | Tier | Status | Started | Done | Notes |
|---|---|---|---|---|---|
| M0. Setup | T0 | [ ] | | | |
| M1. Data Core | T0 | [ ] | | | |
| M2. Grammar | T0 | [ ] | | | Blocked on D-004, D-010, D-011 |
| M3. Capture | T1 | [ ] | | | |
| M4. Tasks & Projects | T1 | [ ] | | | |
| M5. Planning | T1 | [ ] | | | Needs D-013, D-015 |
| M6. Focus | T1 | [ ] | | | Needs D-014 |
| M7. Alpha (v0.1) | T1 | [ ] | | | |
| M8. Intelligence (v0.5) | T2 | [ ] | | | |
| M9. Calendars & Vault | T3 | [ ] | | | Google OAuth verification: start early |
| M10. Mobile & Capture Reach | T3 | [ ] | | | Needs D-003, D-006 |
| M11. AI & Sensory Polish | T3 | [ ] | | | |
| M12. Sync | T3 | [ ] | | | Needs ADR (D-005) |
| M13. Release Hardening | T3 | [ ] | | | Needs D-007 |

---

## Current Focus

- **Active milestone:** none yet
- **Next action:** Confirm D-001 (name) and D-002 (stack). Then start M0.
- **Blocking decisions for next milestone:** D-001, D-002, D-004

---

## Decisions Log

Newest at the bottom. Format: `ID | date | decision | status`.

| ID | Date | Decision | Status |
|---|---|---|---|
| D-000 | 2027-01-01 | Blueprint created from the uploaded feature list. Tiers T0 to T4 defined. | Accepted |
| D-002 | 2027-01-01 | Proposed: Tauri 2 + React + SQLite, with a Rust core. | Proposed |
| D-004 | 2027-01-01 | Proposed: cognitive load stays `@`, contexts move to `%`. | Proposed |
| D-010 to D-016 | 2027-01-01 | Proposed resolutions for spec ambiguities (see Blueprint §4). | Proposed |

---

## Spec Changes

Record any change to a requirement ID here, with the date and reason. Do not edit the requirement silently.

| Date | Requirement | Change | Reason |
|---|---|---|---|
| | | | |

---

## Session Log

Newest session at the top.

### Session 001. 2027-01-01. Blueprint

- **Goal:** Create the planning documents so AI sessions can build the app in stages.
- **Done:** Created `MASTER_BLUEPRINT.md` (tiers, architecture proposal, capture grammar, all requirement IDs with acceptance tests, milestones M0 to M13, open decisions, risks) and this log.
- **Not done:** No code. No decisions confirmed by the human yet.
- **Tests run:** None (no code yet).
- **Decisions proposed:** D-002, D-004, D-010 to D-016 (see Decisions Log).
- **Known issues:** Name and stack are placeholders until confirmed.
- **Next session starts with:** Confirm D-001 and D-002. Then M0: scaffold, CI matrix, token stub.

---

## Session Entry Template

Copy this block to the top of the Session Log for each new session.

```
### Session NNN. YYYY-MM-DD. Milestone MX. Short title

- **Goal:**
- **Requirement IDs in scope:**
- **Done (with IDs):**
- **Not done / carried over:**
- **Tests run and result:** (command and pass/fail counts)
- **Demo script result:** (pass/fail, note any step that needed a workaround)
- **Decisions made (also add to Decisions Log):**
- **Spec changes (also add to Spec Changes):**
- **Friction / bugs found:**
- **Known issues / tech debt (with IDs):**
- **Next session starts with:**
```

---

## Known Issues and Tech Debt

| ID | Area | Issue | Severity | Linked requirement | Status |
|---|---|---|---|---|---|
| | | | | | |

---

## Open Questions for the Human

1. What is the app's name? (D-001)
2. Confirm the stack, or name a preference. Default is Tauri 2 + React. (D-002)
3. For `@deep` versus contexts, is `%calls` acceptable? (D-004)
4. Is the app for personal use only, or will it be shared or released later? This affects D-007 and M13.
5. Which platform do you use daily? This sets the first platform to test against in M3 and M5.

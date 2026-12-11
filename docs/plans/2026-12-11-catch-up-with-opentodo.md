# Catch up with OpenTodo, then surpass it

> **Status: Proposed 2026-12-11.** Waiting on the maintainer's decisions in § 5.
> Planning only; no app or server code changes with this document.
>
> **Owner / tracking:** Unassigned. Self-hosting: #9400, #9413, #10591, #10660.
> Sync: #10393 via [make-sync-boring](2026-11-09-make-sync-boring.md). Time
> entries: #7888, #7890.
>
> **Last verified:** 2026-12-11, SP master `2a21dd6` (latest release v20.3.2),
> OpenTodo `c41d493` (v1.18.0). Verdicts come from the
> [scorecard](../market/scorecard.md#privacy-first-opentodo); the marketing
> evidence is in the [handover](2026-12-11-opentodo-marketing-handover.md).
>
> **Removal condition:** delete once every item in § 3 has an issue, a merged
> change or a recorded decline. Move anything still open to its issue.

**Sections:** [1 Where we stand](#1-where-we-stand) · [2 What "surpass" means](#2-what-surpass-means) · [3 Workstreams](#3-workstreams) · [4 Order](#4-order) · [5 Decisions](#5-decisions-for-the-maintainer) · [6 Not doing](#6-not-doing)

## The short version

- **OpenTodo is ahead on four things:**
  - **Self-hosting:** one `docker run` with no settings, against eight steps
    with a domain and SMTP for SuperSync.
  - **A promise of sync without merge dialogs.**
  - **Breadth:** capture, calendar, reminders, and time entries with start and
    end times.
  - **Marketing reach.**
- **SP is ahead on five:**
  - developer integrations and worklogs
  - time tracking tied to tasks
  - the desktop
  - no server needed
  - nine years of trust
- **Surpassing it does not mean matching its breadth.** It means being the
  best app for focused individual work (the
  [target](../market/README.md#target)) that is also the easiest to self-host,
  and that people actually find.
- **Order:**
  1. SuperSync self-hosted with one command and no required settings.
  2. Sync trust, through the existing plan.
  3. The two must-be-best gaps, if they pass "Does it earn its place?".
  4. Marketing built on 1–3.
  5. Widening the lead where SP already wins.
- **Not chasing:** shared projects, habit streaks, a notes graph, routines,
  agent accounts, or a release every 1.5 days (§ 6).

## 1. Where we stand

From the [scorecard](../market/scorecard.md#privacy-first-opentodo), SP's side:

| Group         | Better                                                                    | Mixed or tie                                          | Worse                                      |
| ------------- | ------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------ |
| Must be best  | Developer integrations (by far), tracking tied to tasks, price (slightly) | Focus, offline/privacy/ownership (self-hosting)       | Time entries; daily planning (slightly)    |
| Must not lose | Platforms (on desktop)                                                    | Sync reliability, first run; mobile polish not scored | Capture, organization, calendar, reminders |
| Won't compete | —                                                                         | —                                                     | Habits, collaboration (by design)          |

The must-be-best rows decide this plan. The must-not-lose rows are already in
the scorecard's gap table, and this plan adds no work there.

## 2. What "surpass" means

Each goal has a signal that needs no telemetry (principle 1):

| Goal                                     | Signal                                                                                                                        | Where it comes from                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| No must-be-best dimension below OpenTodo | Every must-be-best row is Tie or Better against OpenTodo                                                                      | Monthly scorecard refresh                                                              |
| As easy to self-host                     | Empty host to a second device synced in under 5 minutes, with no required setting                                             | A new speed-benchmark job, "Self-host to second device", measured by hand on both apps |
| Sync people trust                        | Sync failures fall in public complaints; no merge dialog when two devices change different fields                             | [Retention](2026-11-13-retention.md) routine and quit log; the "Offline conflict" job  |
| Found by self-hosters                    | Live listings on the self-hosting stores; the public pull count of the SuperSync image; mentions on r/selfhosted and selfh.st | Public pages, checked monthly                                                          |
| Found by people switching                | "Switch from X" pages live; the next survey asks "how did you find SP?"                                                       | Website; survey 2027                                                                   |

Stars are a proxy for reach, not a goal.

## 3. Workstreams

### 3.1 Self-hosting in one container

**Today:** clone the repository, fill in `.env` (domain, public URL, WebAuthn
ids, JWT secret, Postgres password, SMTP), then run `deploy.sh`. The stack is
SuperSync, PostgreSQL and Caddy, needs ports 80 and 443 on a public domain, and
is tested on amd64 only. The web app is a second container with manual CORS
setup ([server README](../../packages/super-sync-server/README.md),
[Run with Docker](../wiki/2.13-Run-with-Docker.md)).

**Target:** `docker compose up -d` from a single downloaded file. No settings
are required, the web app is served from the same address, and it works on a
home network or behind an existing reverse proxy.

Steps, one PR each:

1. **Serve the web app from SuperSync** (#9400, design in the issue). The app
   uses the address it was opened from as its sync server (#9413, open PR).
   This also removes CORS from the self-hoster's list.
2. **Private install without SMTP** (#10591).
   - The first visit creates the owner account with a one-time setup code
     printed to the server log.
   - Other people join by invite link, and registration stays closed.
   - Email login and recovery stay available when SMTP is configured.
   - This changes authentication: it needs a security review before merge
     (§ 5, D2).
3. **No required settings.** Generate the JWT secret and the database password
   on first start, into the data volume. Derive the WebAuthn ids from
   `PUBLIC_URL`. Default to plain HTTP on one configurable port.
4. **Caddy optional.** Make it a Compose profile for people who want automatic
   TLS. Document one recipe for a home network and one for an existing reverse
   proxy, and fix the hard-coded ports and container names (#10660 findings).
5. **ARM64 on real hardware** (#10660). Only advertise it after the test passes.
   Raspberry Pis and NAS boxes are a large part of this audience.
6. **One page:** "Self-host Super Productivity in five minutes" in
   `docs/public/how-to/`, replacing the eight-step path for new installs. Keep
   the full README for operators.
7. **Listings, after 1–5:** Unraid, Umbrel, CasaOS, TrueNAS, the Home Assistant
   add-on store, Coolify/Dokploy templates. Approach PikaPods about managed
   hosting (§ 5, D4). Each listing is a template to keep in step: generate it
   from the release workflow, or list only stores that follow a `:stable` tag.

**Done when:** the self-host job is under 5 minutes with no required setting,
on amd64 and arm64, and the scorecard's self-hosting row is closed.

**Keep:** "no server needed" stays the default. Self-hosting is an optional
path, consistent with principle 1. Server changes that touch the sync protocol
follow the sync PR flow (AGENTS.md rule 16).

### 3.2 Sync trust

OpenTodo's post "Why sync never asks which version you want" is aimed at SP's
"keep local or remote" dialog. This plan starts no parallel sync work:

- **The work is [make-sync-boring](2026-11-09-make-sync-boring.md)** and its
  tracker #10393, under the evidence bar of AGENTS.md rule 15.
- **This plan adds one target** for that work: two devices that change
  different fields of the same data never see a dialog, on every provider. E2E
  coverage of the disjoint-field auto-merge is #8942.
- **Measure** the "Offline conflict" speed-benchmark job on SP and on OpenTodo.
  Record the outcome, not only the time.
- **Publish a decision post only once the dialog is rare in practice** (§ 3.4).
  Claiming it earlier would cost more trust than it wins.

### 3.3 Product gaps that matter

Only must-be-best rows where OpenTodo is ahead. Each still needs
[Does it earn its place?](../feature-review-guide.md#does-it-earn-its-place)
and a Prior art section before design.

- **Time entries with start and end times** (#7888, 7 reactions; #7890, 6).
  - This is the largest product item. Toggl, Clockify and OpenTodo all have it.
  - Sessions already go to CalDAV as events since v20.0.0 (#11181).
  - New synced data that grows with use needs a stated bound (feature review
    guide § Growth of synced data). The design should start there.
- **Daily planning.**
  - Check demand for "re-plan the rest of the day" (OpenTodo's
    `replan-the-day`) in closed and open issues first.
  - Frames, slots and a Today limit are not proposed. They add surface, and
    the planner already scores Better than TickTick.
- **Focus across devices.**
  - v20.1.0 shows when another device is tracking.
  - #12323 (on master, unreleased) asks before taking over tracking from
    another device.
  - Re-score the row after the release. Build nothing more until then.

### 3.4 Marketing

From the [handover](2026-12-11-opentodo-marketing-handover.md), in order:

1. **Audit super-productivity.com.** It was blocked here, so first check
   whether it has a blog, comparison pages or a demo.
2. **A post for each minor release**, in plain words, starting with the next
   one. Link it from the GitHub release and the stores' "what's new".
3. **"Switch from X" pages**, built from the wiki import guides: Todoist first,
   then TickTick, Microsoft To Do, Toggl and Sunsama. Each says what carries
   over and what doesn't. Where they live is D3.
4. **Try with sample data.** The first-week guide in v20.2.0 already offers
   example setups. Check with the [onboarding plan](2026-10-27-onboarding-next-steps.md)
   whether one of them, reachable from the website, is enough before building
   a separate demo.
5. **The self-hosting launch**, when § 3.1 ships: a post on r/selfhosted, the
   selfh.st newsletter and Show HN, with "Self-host in five minutes" as the
   article. This is SP's natural answer to OpenTodo's launch.
6. **Listings:** the self-hosting stores (§ 3.1 step 7) and the AI connector
   directories ([connector plan](2026-10-26-assistant-connector-directories.md)).
7. **One decision post a month**, from SP's own history: offline-first, no
   telemetry, worklogs to Jira, why the app has no account.

### 3.5 Widen the lead

These are where OpenTodo is weakest and SP strongest. Lead the pitch with them:

- **Developer integrations and worklogs.** OpenTodo reads GitHub and GitLab
  issues only and writes nothing back. SP syncs fields both ways with its
  plugin issue providers and CalDAV, and sends worklogs to Jira, OpenProject, Redmine and GitLab. Every
  "switch" page and release post should show one of these.
- **The desktop:** tray, idle detection, enforced breaks, the floating widget.
  OpenTodo's desktop app is planned, not started.
- **No server, no account.** Sync goes to storage people already have, and
  self-hosting is the step up, not the entry fee. Say "Already run Nextcloud?
  Nothing to install."
- **The plugin catalog**, which keeps growing (three community plugins in
  v20.3.0). Each plugin is a page and a reason to stay.
- **Trust as a feature:** since 2017, the release cadence, and proof of no
  trackers (the scorecard's Exodus Privacy idea).

## 4. Order

| When                 | What                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| Now (next two weeks) | D1–D3 decided; website audit (§ 3.4, 1); merge #9413; release post for the next minor          |
| Next release         | § 3.1 steps 1–3 behind a beta tag; first "switch" page; earn-its-place check for #7888/#7890   |
| Release after        | § 3.1 steps 4–6; ARM64 test; self-host job measured on both apps                               |
| When 3.1 is done     | Launch posts (§ 3.4, 5); listings (§ 3.1, 7); scorecard re-scored                              |
| Ongoing              | Make-sync-boring queue; a monthly decision post; the monthly scorecard refresh tracks OpenTodo |

## 5. Decisions for the maintainer

- **D1: storage in the self-host image.**
  - **(a) Recommended:** keep PostgreSQL and ship SuperSync plus Postgres as one
    Compose file with no required settings.
  - **(b) Later, only if a store requires a single container:** an all-in-one
    image with Postgres inside.
  - **(c) Not recommended:** SQLite. The server makes 77 raw SQL calls in 14
    files against a Postgres schema.
- **D2: authentication for private installs.** A setup code in the log for the
  owner, invite links for everyone else, closed registration, and no SMTP.
  Accept the model, and who does the security review?
- **D3: where marketing pages live.** The website (a separate repository, not
  checked here) or `docs/public/`, which follows Diátaxis and holds user
  documentation.
- **D4: managed hosting.** Approach PikaPods or a similar host for revenue
  share and a one-click install, or stay out of hosting?
- **D5: import OpenTodo exports.** Recommendation: not now. No user has asked,
  and the format is new. Revisit on the first request.

## 6. Not doing

| Idea from OpenTodo                  | Why not                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| Shared projects, roles, comments    | Declined in #10830; Plainspace covers sharing                                        |
| Habits with streaks, goals          | Principle 3; "won't compete" in the scorecard                                        |
| Notes graph, daily notes, routines  | Principle 2: new surface that doesn't make focused work faster                       |
| Agent accounts, A2A delegation      | Team features; the in-app AI question stays the scorecard's open decision            |
| A release every 1.5 days, star asks | Churn and noise; trust is SP's edge (principle 3 applies to the project's voice too) |

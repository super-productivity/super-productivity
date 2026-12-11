# Handover: what to learn from OpenTodo's marketing

> **Status: Handover, 2026-12-11.** Research only; nothing is built or published.
> The work it leads to is in [catch-up plan § 3.4](2026-12-11-catch-up-with-opentodo.md#34-marketing).
>
> **Last verified:** 2026-12-11, OpenTodo at `c41d493` (v1.18.0) and the source of
> its website. open-todo.app, reddit.com, news.ycombinator.com and
> super-productivity.com were blocked, so facts from those hosts are search
> snippets, and **what SP's own website already does was not checked**.
>
> **Removal condition:** delete once the catch-up plan's marketing items each
> have an issue, a merged change or a recorded decline.

## The short version

[OpenTodo](https://github.com/OpenTodoApp/OpenTodo) (AGPL, self-hosted, local-first)
reached 1,433 GitHub stars in two months (first commit 2026-10-10). It has no
marketing budget. What it does well comes down to five habits:

1. **One promise, said everywhere:** "Plan your day without renting your to-do
   list." The tagline, the README, the site and the store listings all say the
   same thing.
2. **Every step ends somewhere you can try it:** a demo that gives each visitor
   a private copy with sample data, a quick-add playground on the website, and a
   one-line `docker run`.
3. **A post for each release, and a story behind each decision:** 36 blog posts
   in two months. 20 are release notes; the rest explain a decision ("Why sync
   never asks which version you want") or show a use ("A chores list on the
   kitchen iPad").
4. **Pages for what people search for:** 11 "switch from X" pages, SP among
   them, method guides, use-case "ideas" and how-tos.
5. **Listed wherever its users already look:** self-hosting app stores,
   integration marketplaces and package managers. Each listing keeps bringing
   people in after the launch post is gone.

SP can adopt 2–5 cheaply. 1 is a wording job.

## What they do, with evidence

| Habit          | What exactly                                                                                                                                                                                                                                                                                                                  | Source                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Promise        | The README opens with the tagline, three "Why" bullets (local-first, self-hosted, open source), then a demo GIF and store badges                                                                                                                                                                                              | [README](https://github.com/OpenTodoApp/OpenTodo/blob/main/README.md)                                                                 |
| Try it         | "Try the demo": a private sandbox with sample data, deleted after 2 h idle. `/features/playground` runs quick add and the filter language in the browser                                                                                                                                                                      | README; website `src/pages/features/playground.astro`                                                                                 |
| Release posts  | 20 release posts, plus "What's new" shipped inside the app (Settings → About; the app never fetches it)                                                                                                                                                                                                                       | website `src/content/blog/`; repo `news/`                                                                                             |
| Decision posts | "How OpenTodo is built" (AI agents, specs, CI, said openly), "Your tasks on your server", "Leaving without losing anything", "Why sync never asks", "Gentle mode"                                                                                                                                                             | website `src/content/blog/`                                                                                                           |
| Search pages   | 11 switch pages (Todoist, TickTick, Things, Microsoft To Do, Notion, OmniFocus, Linear, Vikunja, Tududi, SP), each listing what carries over and what doesn't; 10 method guides (GTD, Pomodoro, time blocking, Eisenhower, weekly review…); 30 use-case ideas; 24 how-tos; 6 "toolkits" (household, Raspberry Pi, small team) | website `src/content/{switch,guides,ideas,howto,toolkit}`                                                                             |
| Language       | A German version of the site                                                                                                                                                                                                                                                                                                  | website `src/pages/de/`                                                                                                               |
| Listings       | Unraid app store (two templates), PikaPods (shares revenue with the project), InstaPods (referral), ElfHosted, Home Assistant (HACS), n8n community nodes, an Obsidian plugin, Chrome and Firefox extensions, App Store, Google Play, Homebrew, winget and apt for the CLI; install pages for 21 platforms                    | README; [self-hosting handbook](https://github.com/OpenTodoApp/OpenTodo/blob/main/docs/self-hosting/README.md)                        |
| Launches       | Show HN about 2026-11-16 (snippet) and 2026-12-01 (7 points); an XDA review on 2026-12-04 (snippet); a fix in 0.10.0 "came straight from a Reddit thread"                                                                                                                                                                     | [XDA](https://www.xda-developers.com/vibe-coded-task-manager-made-me-question-why-i-was-still-using-clickup/); blog `opentodo-0-10-0` |
| Feedback loops | A Tally survey linked at the top of the README (2026-11-20 to 12-11), a call for testers (#9), Discord, a support page listing running costs (about €200 a month for Claude), GitHub Sponsors (9 of a 10-sponsor goal)                                                                                                        | README; website `src/pages/support.astro`; [Sponsors](https://github.com/sponsors/pixari)                                             |
| Asks           | "Star and share" in the README since 2026-10-14, with a star-history chart                                                                                                                                                                                                                                                    | README                                                                                                                                |

## What it cost them

- **"Vibe-coded."** On Hacker News the first Show HN drew "the archetype of a
  vibe-coded project", and the top comment suspected bought stars because the
  star chart looked "too linear" (snippets). XDA's review was positive but
  called it "still early", with uneven polish.
- **Discussions are quiet:** 13 threads, at most 5 comments each. Outside users
  file issues daily, but the community is thin beyond that.
- **Pace is falling:** about 750 commits a week in October, about 250 now, with
  one maintainer paying for the agent.

So their reach is wide but trust is shallow. SP's position is the opposite:
nine years, 24.5k stars, store listings everywhere.

## What SP already has (don't redo it)

- A README with a demo reel, a one-line promise and seven store badges.
- A user survey, done: 241 responses ([survey plan](2026-10-27-user-survey.md),
  [feature gaps](2026-11-11-survey-feature-gaps.md)). Don't start a second one
  before its follow-ups land.
- A plan for AI connector directories
  ([assistant-connector-directories](2026-10-26-assistant-connector-directories.md)).
- Wiki import guides for Todoist, TickTick and Microsoft To Do, and public docs
  moving to Diátaxis ([docs/public](../public/README.md)).
- r/superProductivity, Mastodon, X.

## Take, adapt, skip

**Take:**

- A release post for every minor release, in plain words, linked from the
  release notes and the stores' "what's new".
- "Switch from X" landing pages built from the wiki import guides, each saying
  what carries over and what doesn't. Start with Todoist, TickTick, Microsoft To
  Do, Toggl and Sunsama. Toggl and Sunsama charge for what SP gives free
  (time tracking tied to tasks, worklogs, privacy), per the
  [scorecard](../market/scorecard.md#specialists).
- Decision posts. SP has years of material: offline-first, no telemetry, the
  op-log, worklogs back to Jira. One post a month is enough.
- Self-hosting listings, **after** SuperSync runs as one container
  ([catch-up plan § 3.1](2026-12-11-catch-up-with-opentodo.md#31-self-hosting-in-one-container)).
  A listing that leads to today's eight-step install loses the user.

**Adapt:**

- Their demo becomes "open the web app with sample data": no account, no
  server. It is the same idea, and it plays to SP's strength.
- Their method guides become guides to what SP is best at: time blocking,
  Pomodoro and Flowtime, worklogs. Each ends in the matching SP feature.
- Their story is "your tasks on your server". SP's is "your tasks on your
  device; sync only if you want it, to your own Nextcloud or your own server".

**Skip:**

- A second survey now, star-history charts and star requests, and a release
  every 1.5 days. Principle 3 applies to the project's voice too.
- Playing down AI use. SP uses agents too; saying how changes are reviewed is
  the trust answer to "vibe-coded".

## First steps for whoever picks this up

1. Check super-productivity.com for what already exists: blog, comparison
   pages, a demo. This handover could not.
2. Turn one wiki import guide (Todoist) into a "Switch from Todoist" page, and
   use it as the template for the rest.
3. Write the release post for the next minor release from its notes.
4. Draft "Self-host Super Productivity in one container" as the launch post for
   § 3.1 of the plan. It ships when the container does.

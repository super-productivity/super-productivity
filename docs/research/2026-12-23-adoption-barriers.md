# What keeps people from using Super Productivity, and what would help

> **Snapshot:** 2026-12-23, `master` at `769d2a2`, latest release v20.4.0. Research, not a decision.
>
> **Tracking:** no issue yet. The [retention plan](../plans/2026-11-13-retention.md) covers why people leave. This note adds what comes before that: finding the app, installing it, the first day, moving over from another app and connecting a second device.
>
> **Goes out of date when:** the first stable release after v20.4.0 ships, or an issue or PR named here changes state. Delete it once every row of the table has an issue or a recorded decline.

**(snippet)** marks claims seen only in a search summary, because the page couldn't be opened. Everything else was read at the source: in the repository, on GitHub, in the app stores, on Hacker News or in the running app. "Outside" means GitHub users who have no role in the project and no merged code.

## The short version

Much of what stops people isn't a missing feature. It's getting in: signing up, moving over, and finding what is already there. Those who get in mostly like it: 412 of 435 written Google Play reviews in 2026 give four or five stars.

1. **Sync has become quieter, but some people can't get into it.** SuperSync's sign-up and login emails often don't reach Outlook addresses. Missing emails make up 5 of the 11 sync problems outsiders reported since November 1.
2. **The biggest opportunity has a date.** Microsoft To Do shuts down on June 30, 2027. People are already coming from there, but the importer can miss more than half of a large account.
3. **People ask for things the app can already do.** One person gave up in September because they couldn't log time for past days. The app can. Two requests for a list of all tasks are still open, and that exists too.

**Recommendation:** make one journey work from start to finish before that date: someone leaves Microsoft To Do, on a phone, with an Outlook address. That means getting the emails delivered, releasing the complete importer, making reminders reliable and pointing to existing features. None of it needs a new concept, and most of the importer work is already in an open PR.

## What stops people, in the order to fix it

The order is a judgment: how surely it stops someone, how many independent sources name it, and how small the fix is.

| #   | Barrier                                                                      | What shows it                                                                                                                            | Next step                                                                                        | State                                                                                         |
| --- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| 1   | [Sign-up and login emails don't arrive](#1-sign-up-and-login-emails)         | 5 of 11 outside sync reports since November 1; [#11801] open since November 15                                                           | Send through an established mail service; test with new Outlook.com, Hotmail and Gmail addresses | Since December 23 the server code can refuse such addresses and say why. Delivery is unsolved |
| 2   | [The Microsoft To Do import is incomplete](#2-the-move-from-microsoft-to-do) | 50 of 106 lists arrived ([#12506]); reminders on repeating tasks are dropped ([#12089])                                                  | Merge [#12719], release the import in the phone apps, let repeating tasks keep their reminder    | Two parts under way, the third has no issue                                                   |
| 3   | [Existing features aren't found](#3-features-people-dont-find)               | One person left over time logging that exists; two requests for a list of all tasks with 17 and 15 reactions                             | A few text and menu changes                                                                      | First step merged on December 22 ([#12757])                                                   |
| 4   | [Phone reminders aren't trusted](#4-phone-reminders)                         | Top reason for poor Play reviews in 2026 (8 of 23), all from before v20; 14 outside reports by 13 people since September 1, 6 still open | Show the "may be delayed" hint wherever a reminder is set; try two real phones before a release  | Getting better, but nobody owns it end to end                                                 |
| 5   | [Outdated texts mislead newcomers](#5-outdated-texts)                        | The App Store calls the iPhone app an "app for macOS"; old F-Droid header picture                                                        | Correct them                                                                                     | Four corrected together with this note, four open                                             |
| 6   | [Phones mix in English](#6-english-on-phones)                                | 42% of the written Play reviews in 2026 aren't in English; 5 reviewers since November 2025 complain about mixed languages                | Translate the widgets and the notification buttons                                               | The app's own texts were completed on December 23 ([#12761]), the widgets weren't             |
| 7   | [General searches don't lead here](#7-general-searches)                      | Found in 3 of 28 general searches, but in 22 of 28 with words like "open source" (snippet)                                               | Write to the lists that still recommend Microsoft To Do                                          | Open                                                                                          |
| 8   | [Doubts whether data is safe](#8-trust-in-the-data)                          | 3 of the 8 people who left, outside GitHub, named broken updates, lost data or slowness (snippet); [#9762] unanswered since August       | Test Android's cloud backup with a large account; write down when "Beta" ends                    | Open                                                                                          |
| 9   | [No start and end times](#9-start-and-end-times)                             | [#6378] 25 👍, [#7888] 7 👍                                                                                                              | Decide: keep them in the app, or decline clearly                                                 | Needs a decision                                                                              |
| 10  | [People don't hear when a fix is out](#10-replies-on-github)                 | A team reply within a week: 71% of outside bug reports in Q1, 28% in Q4                                                                  | One automatic comment: "Released in vX"                                                          | Open                                                                                          |
| 11  | The pile of overdue tasks                                                    | [#4405] 10 👍; on December 22 one person wrote that they had stopped using the app over it and would like to come back                   | Finish [#12838]                                                                                  | PR open                                                                                       |

Three known causes have no row, because the [retention plan](../plans/2026-11-13-retention.md#3-hypotheses) already owns them and I found nothing new: interface polish (the most common first-month answer in the survey, 18 of 45), missing features (17) and launch failures after an update.

## 1. Sign-up and login emails

SuperSync comes first in the sync setup. Every new account needs a confirmation email, also with a passkey. With an Outlook address, it often doesn't arrive. According to the last word in [#11801], from November 27, Microsoft seems to filter the server's IP address, and the hosting provider was asked to get it unblocked.

- **Reports:** [#11801], [#11886], [#12145], [#12325] and [#12482], plus [#12324] for Plainspace. One person gave up on SuperSync and now uses Dropbox.
- **A different sender probably solves it:** in [#12324] the code did reach the same Outlook mailbox when it went through a forwarding service.
- **It hits a group, not everyone:** the maintainer's check for December 7 found that most new accounts confirmed without trouble ([#12325]).
- **Other sync problems got rarer:** 18 outside reports in September and October, 6 since November 1, lost data included. Outside GitHub, the 8 dated complaints about unreliable sync are all from before September (snippet).
- **It's probably the wrong group to lose:** many people leaving Microsoft To Do are likely to have exactly such an address (assumption).

**Do**

1. Send through an established mail service. In the code that is only an SMTP setting ([`email.ts`](../../packages/super-sync-server/src/email.ts)), but the privacy policy has to name the service.
2. Sign up with new Outlook.com, Hotmail and Gmail addresses, now and before each server release. One reporter got nothing at Gmail either, though other mail reached them late as well.
3. Fix the step next to it: **Use WebDAV, Dropbox or a folder** opens a dialog with SuperSync selected again, asking for its access token ([`dialog-sync-cfg.component.ts:427`](../../src/app/imex/sync/dialog-sync-cfg/dialog-sync-cfg.component.ts)). Select nothing there.

## 2. The move from Microsoft To Do

Microsoft offers personal accounts no replacement ([gHacks], snippet). Our importer shipped three days after the announcement, and the press recommends Super Productivity as a free way out, with two warnings: more complex than To Do ([XDA], snippet) and no shared lists ([How-To Geek], snippet). Ten outside threads and two Play reviews since November 18 come from this group. A second wave is likely in spring: one guide tells its readers to back up now and choose in April ([Office Watch], snippet).

What still goes wrong:

- **Large accounts.** 50 of 106 lists arrived, on another account about 100 of 310. [#12719] fixes this and adds completed tasks with their dates.
- **Phones.** The import inside the apps is merged, but not released. One person looked for it for three hours ([#11941]).
- **Reminders on repeating tasks.** The importer drops them, and I found no issue or PR for that. It needs two optional fields, `startTime` and `remindAt`, in `PluginTaskRepeatCfgSchedule` ([`types.ts`](../../packages/plugin-api/src/types.ts)). The app's own repeat settings have both, but this is a public API, so it needs the [long-term cost check](../feature-review-guide.md#long-term-cost-of-a-change). In [#12089] someone entered the lost reminders by hand and lost them again, because the schedule dialog only changed the current copy. They wrote that they were ready to move on. That second part is fixed ([#12274]).

**Do:** merge and release. Then import one real account with more than 100 lists on a phone and compare the counts before writing to the press about it. Say in the [import guide](../wiki/2.27-Import-from-Microsoft-To-Do.md) that lists can't be shared. Before it points to [Plainspace](../wiki/2.07-Manage-Task-Integrations.md#collaborate-on-a-project-with-plainspace), two things should be settled: its login codes have to reach Outlook addresses, and an App Store reviewer reported duplicated tasks on November 23.

## 3. Features people don't find

"Too much at once" is the most frequent complaint outside GitHub: 19 of 76 people or articles (snippet). The calmer start since v19.3.0 answers that. The price is that people miss things that are only switched off or tucked away.

| What people said                                                                                                                                         | What the app does                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Time can't be logged for a past day. One person gave up over it ([D#7294], September 26), a Play reviewer missed it in February, and [#7890] asks for it | Right-click a task → **Estimate** → **Custom…** → **Add time spent for other day**. No page of the docs mentions it                                                                                                                                                                                  |
| There is no list of all tasks ([#7353], [#6717]), and views miss new projects until you add them by hand (December 19)                                   | A view without a project rule shows every task, also from projects created later (tested, and [described in the docs](../wiki/4.05-Board-View.md#one-list-of-every-open-task)). One click creates that view, but only from an empty day in the Schedule panel, which is switched off on new installs |
| "This Week" should sit next to Today, for someone coming from Microsoft To Do ([D#12448], no answer yet)                                                 | A view with the date rule **This week** gives the list, in its own section of the side menu                                                                                                                                                                                                          |

The reply that closed [#10440] also assumed that a view can't follow new projects. It can. The "All projects" choice invited there would still help, because it says so where people look.

What a new user sees, tried on the current build, on desktop and an emulated phone:

- The README's "How it works" leads with issue import, the schedule, focus sessions and finishing the day. A new install has all four switched off.
- After the first task, neither the screen nor the Help menu names them. Only the last card of the tour does.
- The tour isn't offered when the first task is for another day or in a project. The README's own example, `Call Anna @tomorrow 3pm`, is such a task. The code does this on purpose, because the last tip would have nothing to point at.
- [#12757] is a good first step: the settings search finds switched-off features, and `F` offers to switch on Focus mode.

**Do**

1. Rename the menu entry **Estimate** so that it covers time spent too, for example **Time & estimate**, and describe the path in the docs. Its place and shortcut stay.
2. Add the "All projects" choice, and answer [#7353], [#6717], [#7890] and [D#12448] with the steps that already work.
3. Offer the tour after the first task in every case, just without the tip where it doesn't fit.
4. Add an entry to the Help menu that opens App Features, and say in the README that new installs start small.

These are pointers at the moment someone looks for something. A longer tour isn't needed.

## 4. Phone reminders

Reminders and background timers were the top reason for poor Google Play reviews in 2026: 8 of the 23 written ones below four stars, and two of those people left. All eight are from before v20. Of the 60 written reviews since November 1, only one is below four stars, and it gives no details.

GitHub shows the same trend: 7 outside reports in September, 3 in October, 4 in November, none so far in December. On December 23 the person behind [#10781] confirmed that v20.4.0 works for them. The exception is the iPhone: on December 5 an App Store reviewer got a reminder a month too early (v20.2.0), and I found no issue about it.

So the fixes seem to work. But the retention plan notes that no plan owns the whole path, from a task on the desktop to a ringing phone.

One gap comes from reading the code and wasn't tried on a phone. On new installs, Android 14 and later may delay reminders until the user allows **Alarms & reminders**. The schedule dialog, the deadline dialog and the settings say so. Someone who types `Call Anna @tomorrow 3pm`, or whose reminders come from the desktop or an import, sees none of the three.

**Do**

1. Show the same hint once when the phone sets its first reminder outside those dialogs. A prompt at app start was left out on purpose, and that should stay.
2. Ask the reporters of [#6832], [#10013] and [#10424] to try v20.4.0. The retention plan suggested this on November 13, and none of the three has had a comment since. In [#10781] the same question brought the confirmation.
3. Before each release, take two real phones, one with strict battery saving. Set one single reminder, one repeating reminder and one on the desktop ([#12141]), plus one for next month. Leave the app closed overnight. The first three have to ring, the last one must not.
4. Name one owner for reminders on phones.

## 5. Outdated texts

Four texts were corrected together with this note:

- **[Install page](<../wiki/2.01-Downloads and Install.md#windows>):** it recommended the Microsoft Store "due to certification issues". Windows releases have had to be signed since March, and Windows makes up 49% of GitHub downloads since September.
- **[Sync comparison](../wiki/3.08-Sync-Integration-Comparison.md):** it recommended WebDAV and local file until SuperSync is stable. The app labels them "not recommended / no support" and "experimental & deprecated".
- **[F-Droid text](../../fastlane/metadata/android/en-US/full_description.txt), also in Russian:** it said the app loads data from app.super-productivity.com at every start. New installs start offline, and old ones are switched over ([#8832]).
- **[README](../../README.md):** it didn't mention the importers for Todoist, TickTick and Microsoft To Do.

Still open:

| Where                                                                                     | What it says                                                                                 | What is true                                                                                                   |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| App Store text for iPhone and iPad                                                        | "one local-first app for macOS"                                                              | Apple shows this text to people looking for an iPhone app. It can only be changed by hand in App Store Connect |
| [F-Droid header picture](../../fastlane/metadata/android/en-US/images/featureGraphic.png) | Shows the old design and a task called "Check if autorepair can be extended for broken data" | The app looks different today, and this is a poor first impression for something that holds people's data      |
| [Security policy](../../SECURITY.md)                                                      | "no security expert", "no guarantees"                                                        | Honest, but silent about what exists: end-to-end encryption, signed Windows files, code scanning               |
| [Automatic reply to new issues](../../.github/scripts/triage.js)                          | "a bit overwhelmed", answering has been "kind of draining"                                   | 72% of outside bug reports in Q4 were closed within 30 days                                                    |

F-Droid has no text of its own for the app, so changes in that folder show up there with the next version. Google Play has its own text, without the sentence about loading data.

## 6. English on phones

Five Play reviewers since November 2025 complain about a mix of languages. One of them names the widget and the notifications.

- **The app itself:** in v20.4.0 most languages were about 95% complete, Hebrew 68%. On `master` all 28 are at least 99% complete since December 23 ([#12761]), so the next stable release fixes most of it.
- **What stays English:** the Android widget, quick add and share messages (51 texts in [`strings.xml`](../../android/app/src/main/res/values/strings.xml) without a translated version), the buttons on the tracking and focus notifications (written into the code), and the iPhone widget.

**Do:** translate these texts, about 70 in all. Reminder notifications already get theirs from the app's language files ([`android-reminder-texts.effects.ts`](../../src/app/features/android/store/android-reminder-texts.effects.ts)), so there is a pattern to follow. For Swedish, [#11923] already contains 48 of the Android texts, but it is still open.

## 7. General searches

In a one-off test on one US search tool, the app came up in 22 of 28 searches with a word like "open source", "Linux" or "private", but in only 3 of 28 without one, such as "best to-do app" (snippet). Users say the same: in [D#3586], people who had compared to-do apps for years had only just come across it. Of the 18 people who said in [D#7294] how they found the app, 6 named an AI assistant and nobody an app store. On Hacker News, 23 posts since 2017 got 28 points at most and never more than 3 comments. I found no criticism there, just little attention.

Zapier's Windows list calls it the best private, open-source app, while its general list leaves it out ([Windows][Zapier Windows], [general][Zapier general], snippet). The overall pick of the Windows list is Microsoft To Do, so that list has to be rewritten by June anyway.

**Do:** once the complete importer is released, send Zapier, PCWorld and Office Watch a short, factual note about it. A new name isn't worth it: one person asked for one, and it would cost ten years of links.

## 8. Trust in the data

The SQLite store was parked in September, partly because the on-device backups cover the known total loss ([#7931]), and [#7956] was closed on December 22. That is a sound reason, and it makes the backups more important. [#9762] asks whether Android's cloud backup silently saves nothing above 25 MB. It has been open since August 28 without a comment. For people without sync, that backup is the only automatic way back after a lost phone.

**Do:** test it once with a large account. Then write down when SuperSync stops being "Beta". [Make sync boring](../plans/2026-11-09-make-sync-boring.md#2-definition-of-boring) already has the conditions, and tying the label to B1, B3 and B9 would be enough.

## 9. Start and end times

The app keeps how long someone worked, not from when to when. In [#6378], one person coming from Toggl couldn't switch because of it, a second one replaced Toggl and misses it, and a third runs another tracker alongside. Clockify cut its free plan in April ([Jibble], [Clockify], snippet), so more people may be looking. [#6378] was closed with an optional export to a calendar instead.

This is the one item that needs new synced data, so it needs its own design first. **My recommendation:** try the smallest version, a start and an end per session, because the [market target](../market/README.md#target) says time tracking has to be better than anywhere else. If that turns out too heavy for sync, a clear "no" in [#7888] also helps people decide.

## 10. Replies on GitHub

Bugs get closed as fast as before: 60 to 72% within 30 days, in every quarter of 2026. But fewer people hear from a person. A team reply within a week went from 71% in Q1 to 28% in Q4 for bug reports, and from 37% to 6% for feature requests. Of 544 outside issues completed since September 1, about 250 got neither a version number nor a preview note.

**Do:** when a release goes out, let a workflow comment "Released in vX" on the issues it fixes. The [preview workflow](../../.github/workflows/pr-preview-deploy.yml) already comments on linked issues, so the pattern exists. It takes nobody's time and invites people to try again.

## Why the sources disagree

Each source sees a different stage, so no single one gives the ranking.

| Source                                                  | What comes first                                                                                                          | Who is speaking                  |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Press, forums and review sites: 76 voices (snippet)     | Too much at once (19), sync unreliable (11) or hard to set up (9), no sharing (10)                                        | Newcomers and reviewers          |
| Google Play, 435 written reviews in 2026                | 95% give four or five stars. The other 23: reminders and background timers (8), layout and clutter (5), sync (2)          | Android users                    |
| App Store, 121 written reviews since 2020               | 106 give five stars. Among the 10 with four stars, missing widgets come first (4)                                         | iPhone users                     |
| 209 outside bug reports by 162 people since September 1 | Sync (26 people), desktop interface (19), dates and planner (14); then phone interface, reminders and calendars (13 each) | Technical people who use the app |
| Survey, 45 first-month answers                          | Interface polish (18), missing features (17)                                                                              | People who stayed                |
| Survey, 7 people who had stopped                        | Sync with another provider (2), doesn't fit how they organize (2)                                                         | Too few to rank                  |

Complexity is what the press and forums name most, but it rarely drives people away: 3 of those 19 left, and it cost stars in only 4 of the 435 Play reviews. Failures weigh more. Broken updates, lost data or slowness were named by 6 voices, and 3 of them left. Of the 5 Play reviewers in 2026 who say they stopped, 2 name missing reminders and 1 lost data. The numbers are small, but they point the same way as the retention plan: failures cost more users than a crowded screen.

## What isn't holding people back

- **Speed:** the first screen was ready in 1.1 seconds, and in 2.6 to 4.4 seconds with the processor slowed down four to six times (web build, emulated phone). In 2026, 3 of 435 Play reviews call the app slow.
- **Hidden tracking:** no request to any other host in the first 15 seconds.
- **Widgets:** the most common wish in four-star reviews (6 of 30 on Play in 2026, 4 of 10 in the App Store). The iPhone widget shipped in v20.3.2, and the Android one shows more lists since v20.4.0.
- **Nested subtasks:** [#2657] has 47 👍. They were merged on December 21 ([#12576]) and come with the next stable release.
- **Old versions:** 84% of the outside reports that name a version came from the latest release.

## Leave alone

- **Shared lists.** 10 voices (snippet), nobody left over it, and it was declined in [#10830]. One sentence that points to Plainspace is enough.
- **Memory use of the desktop app.** 6 voices (snippet), and no small fix.
- **AI-written code.** 3 voices since October (snippet), and nobody left over it. A third of the last 500 commits credits Claude, while neither README nor CONTRIBUTING says how such changes are reviewed. One factual paragraph is enough.
- **Telemetry, streaks, "come back" messages.** Against the product principles, and nothing here calls for them.

One thing to keep in mind: some long-time users complain about deliberate changes, not bugs. [#5737] got 49 comments when the Pomodoro timer changed, and one person left because major versions came too fast (snippet). Product principle 5 already covers this.

## What this changes in our own documents

Not edited here:

- **Retention plan:** the short version, § 2 and H1 name the SQLite store as the open fix for data loss. That is outdated since [#7956] was closed.
- **Make sync boring, B3:** 23 outside sync and data-loss reports in the last 90 days, 18 without the missing emails. The target is 10.
- **Scorecard:** the iOS widget (shipped) and nested subtasks (merged) are still listed as gaps.

## How to tell whether it worked

Without telemetry, these five are enough:

- **Emails:** test addresses at each large provider get theirs. A count of unconfirmed sign-ups per mail domain would show more, but belongs to the open decision D1 in the retention plan.
- **Import:** one real account with more than 100 lists arrives complete on a phone.
- **Reports:** repeat the counts for sync (18 in 90 days without missing emails) and reminders (14 since September 1) in March.
- **Stores:** in 2026, 5% of the written Play reviews were below four stars. The share should stay there, and none should name reminders.
- **Survey:** ask the same question about the first month again and compare.

## Method and limits

- **GitHub:** 1,915 issues by 1,042 outside people since 2025-11-01, with comments and discussions. The 209 bug reports since September 1 were sorted by hand, by title, into one group each. Read small differences as equal.
- **Hands-on:** a production build of `769d2a2` in Chromium, on desktop and an emulated Pixel 5. No real phone, no desktop app, no live SuperSync account.
- **Stores and Hacker News:** 850 written Google Play reviews in 18 languages since 2020, 121 App Store reviews from 24 countries, and every Hacker News post and comment that names the app. About a dozen of the Play reviews are also in the retention plan's quit log.
- **Other voices outside GitHub:** search summaries only. Reddit couldn't be opened and is the largest gap.
- **Blind spot:** people who gave up silently. Nobody here speaks for them, and without telemetry that stays so.

[#2657]: https://github.com/super-productivity/super-productivity/issues/2657
[#4405]: https://github.com/super-productivity/super-productivity/issues/4405
[#5737]: https://github.com/super-productivity/super-productivity/issues/5737
[#6378]: https://github.com/super-productivity/super-productivity/issues/6378
[#6717]: https://github.com/super-productivity/super-productivity/issues/6717
[#6832]: https://github.com/super-productivity/super-productivity/issues/6832
[#7353]: https://github.com/super-productivity/super-productivity/issues/7353
[#7888]: https://github.com/super-productivity/super-productivity/issues/7888
[#7890]: https://github.com/super-productivity/super-productivity/issues/7890
[#7931]: https://github.com/super-productivity/super-productivity/issues/7931
[#7956]: https://github.com/super-productivity/super-productivity/issues/7956
[#8832]: https://github.com/super-productivity/super-productivity/issues/8832
[#9762]: https://github.com/super-productivity/super-productivity/issues/9762
[#10013]: https://github.com/super-productivity/super-productivity/issues/10013
[#10424]: https://github.com/super-productivity/super-productivity/issues/10424
[#10440]: https://github.com/super-productivity/super-productivity/pull/10440
[#10781]: https://github.com/super-productivity/super-productivity/issues/10781
[#10830]: https://github.com/super-productivity/super-productivity/issues/10830
[#11801]: https://github.com/super-productivity/super-productivity/issues/11801
[#11886]: https://github.com/super-productivity/super-productivity/issues/11886
[#11923]: https://github.com/super-productivity/super-productivity/pull/11923
[#11941]: https://github.com/super-productivity/super-productivity/issues/11941
[#12089]: https://github.com/super-productivity/super-productivity/issues/12089
[#12141]: https://github.com/super-productivity/super-productivity/issues/12141
[#12145]: https://github.com/super-productivity/super-productivity/issues/12145
[#12274]: https://github.com/super-productivity/super-productivity/pull/12274
[#12324]: https://github.com/super-productivity/super-productivity/issues/12324
[#12325]: https://github.com/super-productivity/super-productivity/issues/12325
[#12482]: https://github.com/super-productivity/super-productivity/issues/12482
[#12506]: https://github.com/super-productivity/super-productivity/issues/12506
[#12576]: https://github.com/super-productivity/super-productivity/pull/12576
[#12719]: https://github.com/super-productivity/super-productivity/pull/12719
[#12761]: https://github.com/super-productivity/super-productivity/pull/12761
[#12757]: https://github.com/super-productivity/super-productivity/pull/12757
[#12838]: https://github.com/super-productivity/super-productivity/pull/12838
[D#3586]: https://github.com/super-productivity/super-productivity/discussions/3586
[D#7294]: https://github.com/super-productivity/super-productivity/discussions/7294
[D#12448]: https://github.com/super-productivity/super-productivity/discussions/12448
[Clockify]: https://clockify.me/help/administration/updates-to-clockify-free-plan
[gHacks]: https://www.ghacks.net/2026/11/19/microsoft-is-retiring-to-do-in-june-2027-and-personal-users-get-no-replacement/
[How-To Geek]: https://www.howtogeek.com/microsoft-is-killing-to-do-this-free-open-source-app-is-the-forever-home-your-tasks-deserve/
[Jibble]: https://www.jibble.io/news/changes-clockify-free-pricing-users-impact
[Office Watch]: https://office-watch.com/2026/microsoft-to-do-replacement/
[XDA]: https://www.xda-developers.com/i-replaced-microsoft-to-do-with-free-open-source-super-productivity/
[Zapier general]: https://zapier.com/blog/best-todo-list-apps/
[Zapier Windows]: https://zapier.com/blog/best-windows-to-do-list-apps/

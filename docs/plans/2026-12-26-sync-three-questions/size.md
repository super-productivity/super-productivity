# Size: why is our sync so big, and would a library help?

> **Status: measured on 2026-12-26** by the size session. The lead session has read how it was counted and added up the parts, but nobody has counted a second time. The advice at the end was given before the trials had results. What counts now is [the plan](README.md).

**Mostly it's our own doing.** We send actions and replay them, so two actions that meet need rules for special cases. These can leave broken data behind, and that needs checks and repairs. Dropping replayed actions would take away the most code. A library would replace very little.

## Where the lines go

About 69,700 lines of code, without tests, comments, blank lines and the app's reducers.

| Purpose                                                                                                  |  Lines |
| -------------------------------------------------------------------------------------------------------- | -----: |
| **From our design:** conflicts 12,500, replacing everything 7,200, checks and repair 5,300, replay 3,800 | 28,800 |
| **Any app like this needs it:** sending 10,100, server 6,200, recording changes 4,200, encryption 3,300  | 23,800 |
| **Dropbox, WebDAV, OneDrive and folders:** their APIs 5,300, the shared file 2,700                       |  8,000 |
| Accounts, screens and settings                                                                           |  6,600 |
| Old formats and versions                                                                                 |  2,300 |

**It's recent.** The code for conflicts grew from about 1,200 to 12,000 lines within the year (TypeScript only). All of sync's TypeScript, counted with blank lines and comments, went from 26,000 to 72,500 lines, and its tests from 81,500 to 287,300.

## Is it just us?

Mostly, but none of these apps does everything we do. Counted without accounts and screens, as far as they could be told apart.

| App            |  Lines | When two changes meet                         | What it doesn't have                                 |
| -------------- | -----: | --------------------------------------------- | ---------------------------------------------------- |
| **Ours**       | 63,100 | Replays actions, with many special cases      | –                                                    |
| Standard Notes | 23,800 | The whole entry, and keeps a copy             | File providers, merging per field                    |
| Joplin         | 15,300 | The whole note, and keeps a copy              | Merging per field (optional for notes)               |
| Logseq         | 14,700 | Undoes its own changes and does them again    | File providers                                       |
| TaskChampion   |  7,400 | **The newer field wins**                      | Projects, settings and lists as entries of their own |
| Anki           |  6,000 | The newer entry wins, sometimes "pick a side" | Encryption, file providers, merging per field        |
| Actual Budget  |  5,400 | **The newer field wins**                      | File providers                                       |

For Things, Todoist and Linear, there was no official description of how they settle conflicts.

## Would a handful of rules be enough?

Nearly. The smallest set:

1. Every field has a stamp, and the newer one wins.
2. What the app writes by itself never beats a person.
3. Counted numbers are added up per device.
4. What can be worked out isn't synced.
5. Deleted and archived are marks on the entry, and archived reads as done.
6. The server refuses a write that is based on an old version.

On the simulated days, with the first prototype of field sync:

- **With 16 of its rules switched off at once,** 3 of 42 days were damaged, all because of archived tasks.
- **Without "the app never beats a person",** 6 of 42 days, and 12 of 17 days with a change on the evening before.
- **If the newer whole entry wins,** 33 of 48 days. So merging per field is worth it.

The days had no sections, folders, boards, settings, moves to the backlog and deleted projects, so they say nothing about the rules for those.

## Would a library help?

Hardly. Two were tried in place of the prototype's core, on the same 48 days with changes on two devices:

|              | Damaged days | Upload per working day |
| ------------ | -----------: | ---------------------: |
| Prototype    |            0 |                  60 KB |
| TinyBase     |            0 |                  62 KB |
| Loro         |            2 |                 181 KB |
| Today's sync |           13 |                  70 KB |

- **TinyBase** has the same rule as the prototype. It would replace about 40 of roughly 2,000 lines, and connecting it takes more than that.
- **Loro, Yjs and Automerge** practically flip a coin if two devices change the same field: the newer value won 96, 106 and 108 of 200 times. Loro also damaged 4 of 6 days with a change on the evening before.
- **None of them knows** which changes the app made by itself (rule 2).
- **Evolu** comes closest as a whole: the newer field wins, encrypted, a server of its own, MIT license. But it has no file providers, it needs SQLite, and one person made 1,483 of its last 1,492 commits. Only read about, not tried.
- **Zero** [refuses changes made offline](https://zero.rocicorp.dev/docs/offline). **PowerSync** leaves [encryption](https://docs.powersync.com/client-sdks/advanced/data-encryption) and writing to the server to us.
- **Not looked at closely:** Jazz, RxDB, PouchDB, Dexie Cloud and Electric.

The try-out is `cells-library.ts` on the branch [`claude/sync-size-question`](https://github.com/super-productivity/super-productivity/tree/claude/sync-size-question). It isn't meant to be merged.

## Why does it take so much time?

- **More than half of the work is fixing.** Of 1,981 commits on sync within a year, 1,019 were fixes. By keywords, so only roughly, most were about conflicts (240) and replacing everything (183).
- **We repair fresh code.** 62% of 58 recent fixes mostly touched code that was less than 90 days old.
- **We find most of it ourselves.** Of 38 issues that recent sync fixes closed, 11 came from users.

The most expensive wish is probably "never ask and never lose anything", together with replayed actions. With field sync, it would be the file providers.

## What it advised then

Go on with the trial of field sync, without a library, and stop building special cases into today's sync. Then decide with a date, because two engines side by side would be worse than either one. Its guess for field sync was about 25,000 lines instead of 63,100, once the old engine is gone. The guess is now 25,000 to 33,000, without Dropbox and WebDAV ([the table](README.md#the-table-to-fill)).

## How it was counted

- **Ours:** `cloc` on `master` as of 2026-12-25 (`6104ba7bb7`): `src/app/op-log`, `src/app/imex/sync`, `src/app/root-store/meta`, the packages `sync-core`, `sync-providers`, `shared-schema` and `super-sync-server`, and the files about sync in Electron, Android, iOS and `src/app/util`. Tests, test helpers and benchmarks were left out by name. That's 78,874 lines in 536 files. Not counted as sync: 4,885 lines of the app's reducers, 3,281 of capture and reminders, and 1,042 of test support.
- **By purpose:** sorted by file name, and nine of the largest files by method. The lines: conflicts 12,477, sending and receiving 10,137, replacing everything 7,200, server 6,236, checks and repair 5,340, file providers' APIs 5,305, recording and storing 4,209, replay and start from the log 3,767, accounts and running the server 3,604, encryption 3,329, screens and settings 3,006, the shared file 2,741, old formats 2,315.
- **The others,** from their public repositories on 2026-12-26. Rust and Clojure were counted with a small script that leaves out comments, blank lines and test modules.

| App            | What was counted                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Standard Notes | Packages of the app for sync, encryption, models, items and storage 13,159, sync server 10,647                      |
| Joplin         | Engine and conflicts 4,860, providers 4,306, encryption 1,740, base items 1,205, the server's items and locks 3,160 |
| Logseq         | App 6,591, shared code and server 8,138                                                                             |
| TaskChampion   | Merging 1,089, encryption 157, connections to servers 2,695, storage 2,010, sync server 1,433                       |
| Anki           | Collection 3,447, media 1,667, server 857                                                                           |
| Actual Budget  | Core 2,313, server 993, budget files, cloud storage and login 2,110                                                 |

# Field sync over files (P14)

**Yes: people who sync through files can move later, and no kind of storage stands in the way.** Nothing was lost in any test of the final version, and it's much faster than today's file sync. For a full yes, only ten minutes with a real Dropbox are missing ([prepared](../../../tools/field-sync/files/README.md)).

A fresh attacker first found seven ways to lose data that my own tests had missed. They are repaired, and the limits were played again. More faults are likely where nobody has looked.

## How it works

One small file holds what changed lately. It names a large file with everything else, which is never changed. When the small one gets too big, everything goes into a new large one. A device compares the small file with its own rows whenever it has changed, and sends again what is missing.

That comparison makes it safe, not the storage: **even Apache, which checks versions, accepted both of two simultaneous writes in 20 of 40 tries.** One file per device would never clash, but no provider can list a folder today, and each device would leave a full copy behind.

## The limits

| Limit                  | Result  |                                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Right**              | **Met** | In the running app over WebDAV, 1 of 67 trial days and 2 of the referee's 51 are wrong. The same three are wrong over SuperSync                                                                                                                                                                                                            |
| **At the same moment** | **Met** | 600 rounds each on Apache, hacdias, a Dropbox stand-in and a folder with a late sync tool, half with two devices, half with three: 0 lost, all equal. On hacdias 313 writes really were overwritten, in the folder 896                                                                                                                     |
| **Interrupted**        | **Met** | 630 rounds, 391 faults that hit: app closed 119, upload broken off 41, answer lost 116, too many requests 115. Nothing lost, no file left broken                                                                                                                                                                                           |
| **Fast and small**     | **Met** | See below                                                                                                                                                                                                                                                                                                                                  |
| **Old versions**       | **Met** | v19.1.0 and v20.4.0 beside field sync in one folder, 8 cases, two old and two new devices with 12 syncs each. Then "Keep remote", "Keep local" and another password in the old app: the new files don't change by a byte. The other way round, field sync deletes its own files and the old ones stay. Each side has everything of its own |
| **Simple**             | Counted | 659 lines for files, about 80 in existing trial files. Nine files of today's sync could go, 2,694 lines. The providers stay. **One new rule, so 29:** if a device replaces all data, only what it had seen of the others goes                                                                                                              |

With 1,000 open and 5,000 archived tasks, on 20 Mbit/s down and 5 up:

|                                                 | Today, one file | Today, split files | Field sync |
| ----------------------------------------------- | --------------- | ------------------ | ---------- |
| A change reaches the other device               | 12.8 s          | 0.6 s              | **0.3 s**  |
| 40 changes, and a look every minute for 8 hours | 2,760 MB        | 4.3 MB             | **2.8 MB** |
| First upload                                    | 45 s            | 27 s               | **2.7 s**  |

The wait for the app's timer comes on top, the same for all. Looking every minute is the default and makes up most of today's traffic; our earlier 49 MB left it out. My invented tasks compress too well: with livelier text I calculate 14 MB for field sync. With 10,000 open and 50,000 archived tasks, a change takes 0.7 s. Today's first upload hit my time limit of 90 s there.

## Beside today's file sync

In two browsers, 50 rounds each:

|                                                               | Today                                                                                                   | Field sync             |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------- |
| Apache                                                        | Nothing lost, but in 55 of 100 rounds a change was still missing after one more sync                    | Nothing lost, 0 of 100 |
| hacdias, both at once                                         | Nothing lost in two runs. A third got stuck after a sync that hung, cause unknown                       | Nothing lost           |
| hacdias, one upload lands on another                          | **50 of 100 tasks gone.** It asks each time which side to keep; the test always took the other device's | Nothing lost           |
| Clock 10 minutes or a day ahead: the later of two names stays | 0 of 8                                                                                                  | 15 of 15               |

- **The clock** (about 50 lines, only in the file part) is set from a tiny file that a device writes, looks at and deletes at its first sync after a start. OneDrive's provider would have to pass the time on, and a folder has no clock. A device that's a day ahead still creates tomorrow's repeating tasks, with both syncs.
- **Through the app's provider,** which reads back every upload, Apache replaced a change without its device noticing right away in 1 of 600 rounds. The next sync brought it back.
- **The folder passes as well,** although our wiki advises against mirroring it with today's sync. With the real Syncthing, 30 of 30 rounds clashed and nothing was lost. Each clash leaves a conflict copy.

## What the attack found, all repaired

Two devices set up while the synced folder is still empty. "Use this device's data" while another one works offline. An older copy of the folder put back after that. Typing during the first sync after it. A folder copied to another server. A wrong answer for the large file, or that file deleted.

**Still open:**

- A device that loses a race and never syncs again keeps its last change to itself.
- If somebody deletes the large file, a new device can't join until another one has looked, once a day.
- A copied app profile, used on two devices, loses tracked time. Closing the tab in the middle of a sync loses some, too: usually 2 to 6 seconds, once 100. Neither is about files; the second also happens over SuperSync.

## What's worse than today's file sync

- Old large files stay for 7 days, a replaced account until the next replacement.
- "Use this device's data" without the old password no longer removes what the others have.
- The reminders that Android fetches in the background read today's file and would have to learn the new one (read in the code, not tried).

## What isn't tested

- Real Dropbox and OneDrive accounts. Microsoft doesn't document the version check for uploads, so that stand-in rests on its general error page.
- The rounds of these two limits ran with the real engine and providers, but in Node. In the browser there were the rounds above and 26 days with lost answers and closed tabs.
- The desktop app, phones, Android folders, and Nextcloud beyond 70 rounds.
- The move of existing data. A stop sign for old versions is no longer in the code. In 16 cases it stopped v19.1.0 and v20.4.0 without a loss; commit `b69f2ce203` still has it. Before that, the trial's own guard has to go: on Dropbox and OneDrive it refuses an account with the real app's data.
- The trial's documents don't name all seeds, so the 67 days may not all be the same ones.

## How to repeat it

Commands: [`tools/field-sync/files/README.md`](../../../tools/field-sync/files/README.md). Planted faults turned the days, the races on hacdias and in the folder, and the Dropbox test red. On Apache it stayed green, because the provider's read-back catches the loss. The speed test and the referee's days had none. Raw results: the `field-sync-files-*.csv` beside this page (`-shapes` is calculated).

**Changed in the shared engine,** about 40 lines. Two are faults over SuperSync, too: data is replaced only once per sync, and "use this device's data" first waits for the last change. Three are only for files: what a replacing device had seen, an empty row for a missing one, and a copied folder as the same account. They cost SuperSync a comparison or two per answer.

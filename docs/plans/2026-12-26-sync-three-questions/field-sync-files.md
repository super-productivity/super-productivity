# Field sync over files (P14)

**Yes: people who sync through files can move later, and no kind of storage stands in the way.** Nothing was lost in any test of the final version. It's much faster than today's file sync, and it loses nothing where today's loses changes or asks which side to throw away. For a full yes, only ten minutes with a real Dropbox are missing ([prepared](../../../tools/field-sync/files/README.md)).

A fresh attacker first found seven ways to lose data that my own tests had missed. They are repaired, and all limits were played again. So more faults are likely where nobody has looked yet.

## How it works

One small file holds what changed lately. It names a large file with everything else, which is never changed. When the small one gets too big, everything goes into a new large one with a new name. A device compares the small file with its own rows whenever it has changed, and sends again whatever is missing.

That comparison is what makes it safe, not the storage. **Even Apache, which checks versions, accepted both of two simultaneous writes in 20 of 40 tries.** One file per device would never clash, but no provider can list a folder today, and every device would leave a full copy behind.

## The limits

| Limit                  | Result  |                                                                                                                                                                                                                                   |
| ---------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Right**              | **Met** | In the running app over WebDAV, 1 of 67 trial days and 2 of the referee's 51 are wrong. The same three are wrong over SuperSync, in the same way                                                                                  |
| **At the same moment** | **Met** | 600 rounds each (half with two devices, half with three) on Apache, hacdias, the Dropbox stand-in and a folder with a late sync tool: 0 lost, all devices equal. On hacdias 313 writes really were overwritten, in the folder 896 |
| **Interrupted**        | **Met** | 530 rounds with 391 faults that hit: app closed 119, connection broken in an upload 41, answer lost 116, too many requests 115. Nothing lost, no file left broken                                                                 |
| **Fast and small**     | **Met** | See below                                                                                                                                                                                                                         |
| **Old versions**       | **Met** | v19.1.0 and v20.4.0 beside field sync in one folder, 8 cases: each side only writes its own files, and the old versions go on syncing with each other, also after field sync has deleted its files                                |
| **Simple**             | Counted | Below                                                                                                                                                                                                                             |

With 1,000 open and 5,000 archived tasks, on 20 Mbit/s down and 5 up:

|                                                 | Today, default | Today, split files | Field sync |
| ----------------------------------------------- | -------------- | ------------------ | ---------- |
| A change reaches the other device               | 12.8 s         | 0.6 s              | **0.3 s**  |
| 40 changes, and a look every minute for 8 hours | 2,760 MB       | 4.3 MB             | **2.8 MB** |
| First upload                                    | 45 s           | 27 s               | **2.7 s**  |

The waiting until the app's timer syncs comes on top and is the same for all. The invented tasks compress too well. With livelier text I calculate 14 MB a day for field sync. With 10,000 open and 50,000 archived tasks, a change takes 0.7 s, the first upload 21 s, a new device 10 s. Today's sync gave no number there: its first upload hit my time limit of 90 s.

**Counted:** field sync needs 659 lines for files and about 80 in existing trial files. Nine files of today's file sync could go, 2,694 lines (4,202 with comments). The providers stay. **One new rule, so 29:** if a device replaces all data, only what it had seen of the others goes. Without it, work that was "sent" into a file nobody had read yet disappeared.

**How often the file is read:** once a minute by each device, which is the app's default. That is 2,460 of the 2,760 MB. Our earlier 49 MB left it out.

## Beside today's file sync

Two browsers, 50 rounds each. "Together": both uploads at the same moment. "One after the other": the second lands on top when the first is through.

|                                                               | Today                                                                                                            | Field sync             |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Apache, both ways                                             | Nothing lost. In 55 of 100 rounds, a change was still missing after one more sync                                | Nothing lost, 0 of 100 |
| hacdias, together                                             | Nothing lost in two of three runs. The third got stuck after a sync that hung; I don't know why                  | Nothing lost           |
| hacdias, one after the other                                  | **50 of 100 tasks gone.** It asks in every round which side to keep, and the test always took the other device's | Nothing lost           |
| Clock 10 minutes or a day ahead: the later of two names stays | 0 of 8                                                                                                           | 15 of 15               |

- **Today's split files** come out the same on Apache and in the last case on hacdias.
- **The clock:** Dropbox and WebDAV note when a file was written. So each device writes a tiny file at its first sync after a start, reads that time and deletes it. OneDrive's provider would have to pass the time on, and a folder has no clock. A device that's a day ahead still creates tomorrow's repeating tasks, with both syncs.
- **Apache:** the 20 of 40 were the server alone. Through the app's provider, which reads back every upload, 1 of 600 rounds replaced a change without its device noticing right away. The next sync brought it back.
- **The folder** passes as well, although our wiki advises against mirroring it with today's sync.

## What the attack found

| What a person does                                                              | Lost before             | Now |
| ------------------------------------------------------------------------------- | ----------------------- | --- |
| Sets up two devices while the synced folder is still empty                      | All tasks of one device | 0   |
| Chooses "use this device's data" while another one works offline                | The offline work        | 0   |
| Goes back to an older copy of the folder after such a replacement               | A week of one device    | 0   |
| Types during the first sync after a replacement                                 | What was typed          | 0   |
| Copies the folder to another server, and moves the devices one by one           | A day of the second one | 0   |
| Gets one wrong answer from the storage for the large file, or deletes that file | Up to everything        | 0   |

**Still open:**

- **A device that loses a race and never syncs again** keeps its last change to itself.
- **If somebody deletes the large file,** a new device can't join until another one has looked, which happens once a day.
- **A copied app profile** that is used on two devices loses tracked time. That isn't about files.
- **Tracked time when the tab closes in the middle of a sync:** usually 2 to 6 seconds are lost, on two of 13 days 41 and 100. The same happens over SuperSync, so it belongs to the shared engine.

## What's worse than today's file sync

- **More space:** old large files stay for 7 days. A replaced account stays until the next replacement.
- **"Use this device's data" without the old password** no longer removes what the others have. They add it again.
- **The reminders that Android fetches in the background** read today's file. They'd have to learn the new one (read in the code, not tried).
- **As today:** each clash in a synced folder leaves a conflict copy. With the real Syncthing, 30 of 30 rounds had a clash, and nothing was lost (played before the repairs).

## What isn't tested

- A real Dropbox or OneDrive account. Microsoft doesn't document the version check for uploads, so my OneDrive stand-in rests on its general error page.
- "At the same moment" and "Interrupted" ran with the real engine and the app's real providers, but in Node, not in the browser. In the browser there were the 400 rounds above and 26 days with lost answers and closed tabs.
- The desktop app, a phone, Android folders, and Nextcloud beyond 70 rounds.
- The move itself: the test devices started empty, and no old data was converted. Before a move, the trial's own guard has to go: on Dropbox and OneDrive it refuses an account that holds the real app's data.
- The trial's documents don't name all their seeds. I played the first of each profile, so the 67 days may not all be the same ones.

## How to repeat it

The commands are in [`tools/field-sync/files/README.md`](../../../tools/field-sync/files/README.md): four WebDAV servers in Docker, one script per limit. Planted faults turned the days, the races on hacdias, rclone and the folder, and the Dropbox test red. On Apache the planted fault stayed green: the provider reads back every upload, and that catches the loss there. The speed test and the referee's days had no planted fault. The attacker's scripts are in `tools/field-sync/files/attack/`. Raw results beside this page: `field-sync-files-storage.csv`, `-shapes.csv` (calculated), `-races.csv`, `-days.csv`, `-referee.csv`, `-speed.csv`, `-browser-races.csv`, `-clock.csv`.

**Changed in the shared engine,** which P15 uses as well, about 40 lines. Two are faults there, too: data is replaced only once per sync, and "use this device's data" first waits for the last change. Three are only for files: which rows a replacing device had seen, an empty row for one that is missing, and a copied folder as the same account. They cost SuperSync a comparison or two per answer and change nothing for it, except that an account it already knows isn't asked about again.

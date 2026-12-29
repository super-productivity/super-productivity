# Field sync over files (P14)

**Yes, people who sync through files can move. Nothing was lost in any of the tests of the final version, and it's much faster than today's file sync.** Two things are missing for a full yes: ten minutes with a real Dropbox ([prepared](../../../tools/field-sync/files/README.md)), and v19.1.0 stops as it should, but doesn't use the word "update".

A fresh attacker first found seven ways to lose data that my own tests had missed. They are repaired, and all limits were played again. So more faults are likely where nobody has looked yet.

## How it works

One small file holds what changed lately. It names a large file with everything else, which is never changed. When the small one gets too big, everything goes into a new large one with a new name. A device compares the small file with its own rows whenever it has changed, and sends again whatever is missing.

That comparison is what makes it safe, not the storage. **Even Apache, which checks versions, accepted both of two simultaneous writes in 20 of 40 tries.** One file per device would never clash, but no provider can list a folder today, and every device would leave a full copy behind.

## The limits

| Limit                  | Result                       |                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Right**              | **Met**                      | In the running app over WebDAV, 1 of 67 trial days and 2 of the referee's 51 are wrong. The same three are wrong over SuperSync, in the same way                                                                                                                                                                       |
| **At the same moment** | **Met**                      | 600 rounds each (half with two devices, half with three) on Apache, hacdias, the Dropbox stand-in and a folder with a late sync tool: 0 lost, all devices equal. On hacdias 313 writes really were overwritten, in the folder 896                                                                                      |
| **Interrupted**        | **Met**                      | 530 rounds with 391 faults that hit: app closed 119, connection broken in an upload 41, answer lost 116, too many requests 115. Nothing lost, no file left broken                                                                                                                                                      |
| **Fast and small**     | **Met**                      | See below                                                                                                                                                                                                                                                                                                              |
| **Old versions**       | **Met, except for one text** | v19.1.0 and v20.4.0, 16 cases: once the stop sign is up, none writes anything, and all keep their unsent changes. v20.4.0 says "Please update!", v19.1.0 only "Ensure all devices run the same version". An upload already under way still replaced a backup file once in all 8 cases; the next sync put the sign back |
| **Simple**             | Counted                      | Below                                                                                                                                                                                                                                                                                                                  |

With 1,000 open and 5,000 archived tasks, on 20 Mbit/s down and 5 up:

|                                                 | Today, default | Today, split files | Field sync |
| ----------------------------------------------- | -------------- | ------------------ | ---------- |
| A change reaches the other device               | 12.8 s         | 0.6 s              | **0.3 s**  |
| 40 changes, and a look every minute for 8 hours | 2,760 MB       | 4.3 MB             | **2.8 MB** |
| First upload                                    | 45 s           | 27 s               | **2.7 s**  |

The waiting until the app's timer syncs comes on top and is the same for all. The invented tasks compress too well. With livelier text I calculate 14 MB a day for field sync. With 10,000 open and 50,000 archived tasks, a change takes 0.7 s, the first upload 21 s, a new device 10 s. Today's sync gave no number there: its first upload hit my time limit of 90 s.

**Counted:** field sync needs 613 lines for files, 47 for the stop sign and about 80 in existing trial files. Nine files of today's file sync could go, 2,694 lines (4,202 with comments). The providers stay. **One new rule, so 29:** if a device replaces all data, only what it had seen of the others goes. Without it, work that was "sent" into a file nobody had read yet disappeared.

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
- **Compared with SuperSync:** files have no clock of their own, so a device with a wrong clock isn't corrected.
- **As today:** each clash in a synced folder leaves a conflict copy. With the real Syncthing, 30 of 30 rounds had a clash, and nothing was lost (played before the repairs).

## What isn't tested

- A real Dropbox or OneDrive account. Microsoft doesn't document the version check for uploads, so my OneDrive stand-in rests on its general error page.
- "At the same moment" and "Interrupted" ran with the real engine and the app's real providers, but in Node, not in the browser. In the browser there were 26 days with lost answers and closed tabs, before the repairs.
- The desktop app, a phone, Android folders, and Nextcloud beyond 70 rounds.
- The move itself: the test devices started empty, and no old data was converted.
- The trial's documents don't name all their seeds. I played the first of each profile, so the 67 days may not all be the same ones.

## How to repeat it

The commands are in [`tools/field-sync/files/README.md`](../../../tools/field-sync/files/README.md): four WebDAV servers in Docker, one script per limit. Planted faults turned the days, the races on hacdias, rclone and the folder, the old versions and the Dropbox test red. On Apache the planted fault stayed green: the provider reads back every upload, and that catches the loss there. The speed test and the referee's days had no planted fault. The attacker's scripts are in `tools/field-sync/files/attack/`. Raw results beside this page: `field-sync-files-storage.csv`, `-shapes.csv` (calculated), `-races.csv`, `-days.csv`, `-referee.csv`, `-speed.csv`, `-old-versions.csv`.

**Changed in the shared engine,** which P15 uses as well: data is replaced only once per sync, "use this device's data" first waits for the last change, an empty row counts as missing, and a copied account isn't asked about again.

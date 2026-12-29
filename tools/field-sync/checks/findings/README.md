# Real faults found while testing the tests

None of them was planted. A and B are two devices of one person. "Shown by" is what makes it
visible again. The random days (`days.mjs`) tolerate the ones marked with a star, otherwise
each of their runs would be red; the comments there say where.

| #    | What a person does                                                                                                                       | What they see                                                                                                      | Shown by                                    |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| 1 \* | A task with 25 minutes of its own gets subtasks and is archived. In the archive, somebody renames a subtask and then enters time for it. | The other device shows 25 minutes less for the task.                                                               | `archived-subtask-time.mjs`                 |
| 2 \* | A task is under a task that is itself a subtask on another device, and one device makes that one a main task again.                      | That device shows the inner task in the wrong place until the next news arrives.                                   | `days.mjs`, set `limbo` left out            |
| 3    | The end of work is corrected by hand, and within the same minute another device starts to track.                                         | The devices show different ends of work.                                                                           | `days.mjs`, once                            |
| 4 \* | A task in a section is deleted and the deletion is taken back.                                                                           | On that device the task has left the section, on the others it is still in it.                                     | `days.mjs`, set `limbo` left out            |
| 5 \* | An account holds only habits. A device with data of its own signs in.                                                                    | The two are mixed, nobody is asked.                                                                                | `days.mjs` with small answers of the server |
| 6    | A deletes a task. B, which doesn't know yet, tracks a short time on it within a minute after that.                                       | The task is gone with the time. Today's tests expect it to be kept.                                                | `supersync-delete-vs-time-delta.spec.ts`    |
| 7 \* | A deletes a task with one subtask. B, which hasn't synced since, deletes just the subtask later. It can be three days later.             | The deleted task is back on both devices. Not with v20.4.0.                                                        | `deleted-task-comes-back.mjs`               |
| 8 \* | A device moves to another account that has never written a note for the daily summary.                                                   | The device keeps the note of the old account. The other devices of the new account don't see it. Not with v20.4.0. | `note-of-the-old-account.mjs`               |

`backup-then-other-account.mjs` shows something that is **right**: a backup is restored, never
sent, and the device then goes to another account. The person is asked first.

`e2e/move/today-too.spec.ts` plays 7 and 8 with a released version of today's sync.

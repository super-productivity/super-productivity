# The simpler log: where the experiment stands

> **Status: Handed over on 2026-12-26** to the session on question 2 of [the plan](README.md). It is an afternoon's experiment in the simulation. Nothing in the app uses it.

> **Since then:** a second version exists on `claude/sync-q2-simple-log`. Its first numbers are in [the plan](README.md). This page describes the first version.

## The idea

- The server's log is the truth, and its order decides.
- Every device keeps the state that this order gives, the **base**.
- To sync, a device goes back to its base, applies what is new, does its own unsent changes again on top, and sends them.
- No winners, no operations that repair other operations, and nobody reads the vector clocks. A device still fills them in, so the server and released versions accept its changes.

So all devices that have seen the same log show the same, as long as the reducers give the same result everywhere. This is known as rebasing. Whether it loses less than today's sync on real days is the open question.

## What exists

- [`simple-log.ts`](../../../src/app/op-log/testing/integration/sync-fuzz/simple-log.ts), about 400 lines, driven by `useSimpleLog()` in `sync-fuzz-harness.ts`. It talks to the simulated SuperSync server with today's protocol.
- Two engines for the simulated days, with rules added by name:

```bash
node --experimental-strip-types src/app/op-log/testing/integration/sync-fuzz/days-tools/run.ts --seeds "light:125,397 work:2,86" --engines "today server,simple server+fresh+merge,mixed server+fresh+merge"
```

- `simple` runs it on every device. `mixed` runs it on one device and today's sync on the others.
- Rule `fresh`: an archive action done again takes the tasks as they are now, not the copies it carries.
- Rule `merge`: if both sides changed the same field, counts add up, tags are merged, and otherwise the newer change wins. It sends a patch that released versions understand.

## Results so far

Measured with the **first version**, which had `fresh` but not `merge` and passed the log around without the server's protocol. 351 of the 445 [known days](known-days.csv); the run was stopped before the rest.

|         | Days | Today | With both fixes | Simpler log, first version |
| ------- | ---- | ----- | --------------- | -------------------------- |
| Light   | 96   | 7     | 4               | 3                          |
| Working | 114  | 17    | 7               | 9                          |
| Heavy   | 70   | 4     | 0               | 3                          |
| Travel  | 49   | 20    | 9               | 18                         |
| Week    | 22   | 13    | 4               | 17                         |
| **All** | 351  | 61    | 24              | 50                         |

The devices never differed. On the weeks it did worse than today's sync. Four causes explain all 50 days:

| Cause                                                                                                              | Days | State                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------ | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A device that was offline adds the day's repeating task again, over one that is done or archived elsewhere already | 22   | Open. Idea: adding an entry that exists already does nothing                                                                                                                                  |
| Both count the same habit                                                                                          | 18   | `merge` covers it                                                                                                                                                                             |
| The older change to the same field arrives later and wins                                                          | 8    | `merge` covers it for notes. Not for plans: that action doesn't name the task it changes, so compare the state before and after instead of the entries an operation names. Example: `work:86` |
| Time tracked on a task that was archived meanwhile                                                                 | 2    | Open. Idea: the time goes to the archived task. Examples: `work:251`, `heavy:71`                                                                                                              |

The **second version**, with `merge` and the server's protocol, has only seen seven days that were wrong before. It got 4 of them right (light 125, 397 and 5022, work 2). With one device on today's sync it got 3 right.

## Not looked at yet

- lost answers, an app closed in the middle of a sync, a wrong clock, two devices syncing at the same moment
- restored backups, imports, encryption being switched on, a log the server has shortened
- Dropbox, WebDAV, OneDrive, folders
- the price of going back: a large account, a large archive, many unsent changes, an old phone
- what a person sees while it happens: open panels, fields being edited, undo
- which reducers don't give the same result on every device
- how many lines could go, and which must stay for released versions

## Before building on it

Give other ways to simplify a short, honest look first. One is close by: send which fields changed instead of which action was done. Released versions already understand such patches, and nothing would have to be done again.

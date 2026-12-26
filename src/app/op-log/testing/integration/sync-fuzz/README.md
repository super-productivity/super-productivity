# Sync fuzz preservation oracle

The runner checks convergence, restart stability and preservation separately.
A converged outcome can still lose content. This is test infrastructure: it
changes no persisted model, operation payload, provider or production resolver.

## Ledger contract

`executeIntent` records supplied creation values (task/habit titles, note
content, context pinning and Today scheduling) and edits. It does not turn all
model defaults into user writes. Starting a done/unscheduled task records the
implicit `isDone` and `dueDay` writes immediately after their own dispatches.
`FuzzWrite.time` overrides the intent's final op time for those early writes;
subsequent time deltas and context-session ops must not advance their edit time.
Archiving records the due-date clears that `ArchiveService` applies to its
archived snapshot; these are intentional writes, not scheduling losses. Two
concurrent archives retain both clears rather than excusing one another as
losing edits.

A project task's initial unscheduled `dueDay` is `isBaseline: true`: a known
value a whole-entity winner may carry, not a preservation obligation by itself.
Once an actual due-day write exists, the ordinary field oracle compares it with
that baseline and still reports an unexplained older value. Imported field values likewise remain known baselines that a whole-entity
winner can carry. Creation/import baselines are not a license to accept
arbitrary content or to ignore an isolated later edit.

`lost-entity:<type>` now requires existence when:

- There is a retained intent or replacement entity and no retained delete.
- An explicit creation/restore is causally after every retained delete.
- Exactly one plain edit and one delete are concurrent, the edit wins their
  original timestamp/client-id comparison, and every other intent on that
  entity belongs to both sides' causal past. This isolates a two-device
  crossing without simulating subsequent resolution operations.

A causal **creation** starts a new lifetime: preceding field/time obligations
and imported baseline content can reset to defaults. A **restore** carries an
archived snapshot and does not excuse earlier content wholesale. Legitimate
delete absence and concurrent archive precedence remain accepted, except that
a title, notes or tracked time must reach the archived task (#12930). Archived
tasks count as present. Import and USE_REMOTE filtering still run before these
checks, so intentional replacement can discard old/concurrent work, while
retained post-import creations/edits remain checked.

## Mixes, setup and project membership

A new intent goes into a mix of its own (`sync-fuzz-profiles.ts`), never into
an existing one, and `generateIntent` draws its extra targets inside its own
`case`: the draws before the `switch` are shared by every mix, so one more
there changes every existing trace. Entities only that mix needs are created by
a setup of its own (`MOVE_SETUP`, `NEST_SETUP`), which a replayed trace gets
when its steps contain the intent. The other mixes' traces, pins and the fixed
120-seed baseline then stay as they were. `npm run sync-fuzz:compare` does not
compare a mix the base lacks; the PR that adds one states its signatures. In
the random sweep, a pin that moves a task explains only a run that moves one,
so its primary does not hide that signature in the other mixes.

The `move` mix adds two projects and `moveTask` (`moveToOtherProject`, as
`TaskService.moveToProject` dispatches it). The ledger records the target as
`task.projectId`. A move carries the flat pre-move task, but conflict
resolution reads it as the `projectId` it writes (#11685), so a crossing with
one is checked per field like an edit, not as whole-entity.

The `nest` mix seeds two subtask families (`NEST_SETUP`: t1 holds s1, s2 and
s3, with s3 nested under s1; t3 holds s4 and s5) and adds `addSubTask`
(optionally linked to a middle task), `nestTask` and `unnestTask`. The last two
are one `updateTask` of `nestedUnderId` (`null` to clear), drawn only where the
link would be honored. The ledger records `task.nestedUnderId`. Tracking a
subtask mirrors `planStartedTaskForToday$`, which skips it when its parent is
in Today. Not modelled: deleting or archiving a parent or a parent's last
subtask (the reducers move time between them, which the time oracle would read
as lost), and moving a nested task to another middle task. These checks see
only the acting device, so deletes on two devices at once can still empty a
parent: each device then copies a different subtask's time onto it, and the
divergence oracle reports the difference (with or without nesting).
A delete that crosses an unnest stores "not nested" two ways: the unnesting
device keeps `null`, the others recreate the task without the field (the LWW
recreate drops `null` values from a partial entity). Both mean not nested; the
oracle reports `recreated:field-unwritten:task.nestedUnderId` with a
divergence and a restart change.
A trace gets the families only while it keeps an `addSubTask`, `nestTask` or
`unnestTask` step, so a shrunk trace keeps one even where it changes nothing;
check whether it did before reading a failure as caused by nesting.
Over 150 seeds (measured 2026-12-18) every other `nestedUnderId` signature
also shows with a rename or notes edit in its place: a delete crossing an
edit (`recreated:*`), and an edit plus tracking on one device crossing
tracking on another (`[C renameTask s4; C track s4; B track s4]` diverges on
the title with master's sync code, while the same steps on `s2` or a
top-level task pass).

`checkProjectMembership` runs only in a run that moves tasks: every top-level
task is in exactly one of its own project's `taskIds`/`backlogTaskIds`, in no
other project's, and every listed id is a live top-level task
(`membership:*`). It needs no ledger. Not modelled: backlog moves, subtasks
(their parent's move carries them), and a move concurrent with a project
delete.

## Boundaries and classifications

Missing entities after multi-device or multiple-round delete conflicts remain
unclassified unless a causal recreation proves existence. The oracle is not a
second conflict resolver and does not promise global per-field LWW. The existing
latest-field model retains its documented pairwise/whole-entity approximations
in `Ledger.crossing` and `checkLatestWrite`; concurrent NOTE fields and opaque habit counts
still have whole-entity semantics. A NOTE crossing accepts either side's snapshot
only when its last visible field write accounts for the value: a creation/import
baseline both sides overwrote cannot excuse complete content loss. A delete's
side cannot supply a surviving snapshot. With no concurrent intent on a note,
its latest field write is checked even when the old value is a supplied baseline.
Note reorders are not indexed by entity in the ledger, so only a reorder
concurrent with the latest edit conservatively excludes this check; a completed
historical reorder does not excuse losing a later isolated edit. The reorder
intent stores context and move indices, not affected note IDs, so even an
unrelated concurrent reorder remains a bounded gap in this check.

Recording creation values can change a lost-edit signature from
`field-reverted`/`field-unwritten` to `older-write-won`, or explain an older
baseline carried by a valid whole-entity winner. It does not erase a convergence
failure. The three `remote-win-keeps-local-edit` pins retain their divergence
signatures even though the winner's baseline field is now accounted for.

The oracle specs include deliberately corrupted **real harness outcomes**:
missing winning notes and lost note content in both upload orders, content
loss after completed project/Today reorders, corrupted supplied creation
values, lost implicit scheduling, lost retained post-import creations/edits,
and a missing causal recreation. Unit controls cover legitimate delete absence,
archive precedence, original-time comparison and ambiguous delete crossings.
The baseline-carry controls also reject values no intent supplied.

## Triage: is a finding a bug?

Most seeds show some signature; few are new bugs. These checks narrow a
finding down. None of them clears one: only the last two decide.

| Check              | How                                                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Order-only?        | `FuzzFailure.orderOnly`: both sides hold the same list members in another order. Read last: an order bug is still a bug.                                         |
| Settled?           | Every run syncs for up to `SETTLE_ROUNDS` edit-free rounds and compares with a fresh device before the oracles look. A state that needs more rounds still shows. |
| Minimal trace      | `shrinkTrace`, keeping a list signature more than order; a signature that shows in fewer replays than ran is a harness bug first.                                |
| Seen before?       | `pinHints`: pins in `sync-fuzz-pinned-traces.json` with the same action kinds. Replay those first; a clean pin among them is not proof of a regression.          |
| Core or transport? | Replay the shrunk trace on SuperSync and on the file transport (`sync-fuzz-file-transport.ts`).                                                                  |
| Reachable?         | By hand: can the UI produce the shrunk steps, and does the real server or provider answer as the fake does?                                                      |
| Real?              | An E2E reproduction with real clients, which a fix needs anyway (AGENTS.md, "Reproduce first").                                                                  |

`sync-fuzz-triage.benchmark.ts` runs the first five checks over a fixed seed
sweep on both transports. It prints one line per signature (`CANDIDATE` if
some run shows it as more than order, with `more-than-order=n/m` when not all
do; else `ORDER-ONLY`) with seed counts per transport, then one `SHRUNK` line
per distinct shrunk trace: the candidate signatures that shrank to it, every
signature three replays showed on each transport (`(order)` where it was
order-only), and its pin hints. Whether
a finding is new since a release is a separate run:
`npm run sync-fuzz:compare -- <release tag>`. Read the output with its limits
in mind:

- A pin hint compares action kinds only (plus the field of a note or habit
  edit), not devices, order or sync points. It says which pins to replay
  first: most traces beside a clean pin are another trace, not that fix
  regressing. A trace without a hint is not new for that: a shrink can stop at
  a larger trace than the pin.
- Traces are distinct by their exact steps. Two shrunk traces can still be
  one bug, and one shape can hold several.
- `no failure` on a transport is three clean replays there; a signature
  missing from a transport that shows others is not a clean run.
- An answered conflict dialog is not a failure. Generated runs answer the one
  the app opens for a local data conflict (a remote snapshot over unsynced
  changes in file sync; first remote ops on a never-synced device with data
  on either transport), and only what the answer drops is judged. The table
  ends with the runs per transport that answered one: the more there are,
  the less that column says.
- The file transport is sequential like the rest of the harness: it exercises
  the file adapter's snapshot, trimming and revision logic, not two uploads
  racing each other. A restart (`r`) keeps the adapter's in-memory revision
  state, so restart oracles do not cover reloading it; only a kill reloads it.
- A kill (`x` on a step, `killProbability` for generated traces; file
  transport only) fails the x-th durable write of that step's sync and every
  later one, then restarts the device with the adapter's persisted state
  reloaded. Durable writes are read-write database transactions, the adapter's
  cursor state and remote uploads; an upload counts twice, so a kill can fall
  between its landing and the response. A sweep with kills is not comparable to one
  without: a killed sync also changes the order later syncs run in, so replay
  the shrunk trace without its `x` before blaming the kill.

## Verification

Run the focused suite with:

```sh
npm run test:file -- 'src/app/op-log/testing/integration/sync-fuzz/*.spec.ts'
```

For a comparison, run `sync-fuzz-signature-report.benchmark.ts` on the old and
new oracle with the same profiles/seeds, or use `npm run sync-fuzz:compare`.
CI runs that comparison against the base on PRs that touch client sync code
(`Sync Fuzz Compare` in `e2e-sync-pr.yml`, informational).
The report benchmark deliberately calls `fail()` to export its JSON; its
nonzero exit is expected and is **not** a passing test suite. Compare original
executed steps and values before classifying changed signatures. The standard
report reads device C's live state, so it cannot certify every device/archive.
Do not use a shrunk trace to clear a newly failing original seed.

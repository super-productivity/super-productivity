/**
 * Field-level LWW resolutions (direction A of
 * docs/sync-and-op-log/lww-field-level-resolution.md, #10379, #10260).
 *
 * An update-vs-update conflict resolves per field (#10422): the remote ops
 * apply as themselves, and the resolver re-sends, as `'patch'` LWW Updates,
 * only its own fields whose latest write is newer than every remote write of
 * the same field, each at that write's own timestamp
 * (`localWinningFieldGroups`). This generalizes SPAP-14's disjoint merge to
 * overlapping fields. Released clients since v18.15.0 apply `'patch'` as a
 * merge (`updateOne`), so no marker, wire key or schema bump is needed.
 *
 * No Angular; persistence is supplied by the caller.
 */

import { deepEqual, extractActionPayload } from '@sp/sync-core';
import { ActionType, isLwwUpdatePayload, OpType } from '../core/operation.types';
import type { EntityConflict, Operation } from '../core/operation.types';
import type { EntityType } from '../core/operation.types';
import { RECREATE_FALLBACK } from '../core/recreate-fallback.const';
import type {
  MixedSourceWrittenOperation,
  OperationLogStoreService,
} from '../persistence/operation-log-store.service';
import {
  compareVectorClocks,
  mergeVectorClocks,
  VectorClockComparison,
  VectorClock,
} from '../../core/util/vector-clock';
import { isMultiEntityOperation } from '../util/get-op-entity-ids.util';
import {
  clearedFieldsOf,
  isAdditiveTimeOp,
  isDisjointMergeEligible,
  projectMoveTarget,
  promotionWrites,
  shortSyntaxWrites,
  isOpaqueChangeOp,
  isScheduleForTimeOp,
  isPlanForTodayBesideDisjointUpdates,
  mergeChangedFields,
  NOISE_FIELDS,
  rowFields,
  sideNonNoiseKeys,
  SYNC_TIME_SPENT_FIELDS,
  writesNoTaskTime,
} from './conflict-disjoint-merge.util';

import {
  timePreservingTaskIds,
  isTimelessTaskPatch,
} from './time-preserving-task-snapshot.util';

/**
 * Fields whose clear a v18.15.0–v18.21.x receiver would drop from a patch
 * (it ignores `clearedFields`), leaving a reminder that fires (#10393,
 * decision 3). A resolution that clears one of them keeps the whole-entity
 * path, unless today's disjoint merge already patched it.
 */
const REMINDER_FIELDS: readonly string[] = [
  'reminderId',
  'remindAt',
  'dueWithTime',
  'deadlineRemindAt',
];

const isSyncTimeSpentOp = (op: Operation): boolean =>
  op.actionType === ActionType.TIME_TRACKING_SYNC_TIME_SPENT;

/** The ops whose fields the patch carries: a time delta never is one. */
const fieldOps = (ops: Operation[]): Operation[] =>
  ops.filter((op) => !isSyncTimeSpentOp(op));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * True for an op whose payload states its change as `{ id, changes }`. Some
 * readable actions carry a flat entity instead, e.g. `moveToOtherProject`'s
 * full PRE-move task: read as fields, it would write the old `projectId` (and
 * `subTasks`) back. Today's disjoint merge never overlaps with such a
 * snapshot, but a patch of overlapping fields or of a rejected edit must not
 * take its values.
 *
 * A single-task `moveToOtherProject` counts as changes-shaped: it is read as
 * the one field it writes, `{ projectId: target }` (`projectMoveTarget`), never
 * as its pre-move task (#11685). `applyShortSyntax` and `convertToMainTask` count
 * too: they are read as the fields they write (`shortSyntaxWrites`,
 * `promotionWrites`).
 */
const isChangesShapedOp = (
  op: Operation,
  payloadKey: string,
  entityId: string,
): boolean => {
  if (projectMoveTarget(op, entityId) !== undefined) return true;
  if (shortSyntaxWrites(op, entityId) !== undefined) return true;
  if (promotionWrites(op, entityId) !== undefined) return true;
  const entity = extractActionPayload(op.payload)?.[payloadKey];
  return isRecord(entity) && entity['id'] === entityId && isRecord(entity['changes']);
};

export interface FieldPatchSides {
  localOps: Operation[];
  remoteOps: Operation[];
  payloadKey: string;
  entityId: string;
}

/**
 * True for an LWW resolution row of this one entity (a patch or snapshot
 * another device built). It applies as itself; only which fields it writes is
 * read (`rowFields`), never its values (#10393 decision 5).
 */
const isEntityRow = (op: Operation, entityId: string): boolean =>
  op.opType === OpType.Update &&
  op.entityId === entityId &&
  !isMultiEntityOperation(op) &&
  isLwwUpdatePayload(op.payload);

/**
 * True when `side` promotes the subtask and `otherSide` writes its tags. The
 * reducer takes a promotion's tags from the stored task, so applying it as
 * itself beside such an edit could leave each device with other tags.
 */
const isPromotionBesideTagWrite = (
  side: Operation[],
  otherSide: Operation[],
  { payloadKey, entityId }: FieldPatchSides,
): boolean =>
  side.some((op) => op.actionType === ActionType.TASK_SHARED_CONVERT_TO_MAIN) &&
  otherSide.some((op) =>
    isEntityRow(op, entityId)
      ? (rowFields(op)?.includes('tagIds') ?? true)
      : 'tagIds' in mergeChangedFields([op], payloadKey, entityId),
  );

const isDayOnlyPromotion = (op: Operation, entityId: string): boolean => {
  const writes = promotionWrites(op, entityId);
  return !!writes && 'dueDay' in writes && !('dueWithTime' in writes);
};

const isAppointment = (op: Operation, entityId: string): boolean =>
  isScheduleForTimeOp(op) ||
  typeof shortSyntaxWrites(op, entityId)?.['dueWithTime'] === 'number';

/**
 * True iff the conflict resolves per field. Unlike `isDisjointMergeEligible`,
 * both sides may write the same field.
 *
 * - No multi-entity op and no DELETE on either side (whole-entity paths).
 * - The local side is readable `{ id, changes }` field updates (its values are
 *   re-sent); the remote side is readable ops or LWW rows of this entity,
 *   which apply as themselves. Other opaque ops (habit counts,
 *   `planTasksForToday`) keep whole-entity LWW (decision 6).
 * - Both sides wrote a real (non-noise) field; a noise-only side is left to
 *   whole-entity LWW, which loses nothing real.
 * - Time stays out of the re-sent fields: a local `syncTimeSpent` delta is kept
 *   with its original identity (`keptLocalTimeDeltas`). A remote delta,
 *   `removeTimeSpent` (clamps, so it does not commute), or a delta beside an
 *   absolute write of the time fields refuses.
 * - A promotion beside a tag write refuses (`isPromotionBesideTagWrite`).
 * - Re-sent fields that clear a reminder field refuse (`REMINDER_FIELDS`),
 *   unless the conflict is disjoint, which patched clears before.
 */
export const isFieldPatchEligible = (sides: FieldPatchSides): boolean => {
  const { localOps, remoteOps, payloadKey, entityId } = sides;
  const allOps = [...localOps, ...remoteOps];
  if (allOps.some((op) => isMultiEntityOperation(op) || op.opType === OpType.Delete)) {
    return false;
  }
  if (
    allOps.some((op) => op.actionType === ActionType.TASK_REMOVE_TIME_SPENT) ||
    remoteOps.some(isSyncTimeSpentOp)
  ) {
    return false;
  }
  const rows = remoteOps.filter((op) => isEntityRow(op, entityId));
  const local = sideNonNoiseKeys(localOps, payloadKey, entityId);
  const remote = sideNonNoiseKeys(
    remoteOps.filter((op) => !rows.includes(op)),
    payloadKey,
    entityId,
  );
  if (!local || !remote || local.absolute.size === 0) {
    return false;
  }
  if (remote.absolute.size === 0 && rows.length === 0) {
    return false;
  }
  if (
    local.additive.size > 0 &&
    SYNC_TIME_SPENT_FIELDS.some(
      (field) =>
        local.absolute.has(field) ||
        remote.absolute.has(field) ||
        rows.some((row) => rowFields(row)?.includes(field) ?? true),
    )
  ) {
    return false;
  }
  if (
    isPromotionBesideTagWrite(localOps, remoteOps, sides) ||
    isPromotionBesideTagWrite(remoteOps, localOps, sides)
  ) {
    return false;
  }
  // Kept from when a schedule read as the whole old task (#12921): a typed time
  // beside it still resolves as a whole, so the older side is lost. Not needed
  // for correctness since only the schedule's own fields count (#11184).
  if (
    localOps.some(isScheduleForTimeOp) &&
    SYNC_TIME_SPENT_FIELDS.some((field) => remote.absolute.has(field))
  ) {
    return false;
  }
  // Today's disjoint merges already re-sent such ops and clears; unchanged.
  if (rows.length === 0 && isDisjointMergeEligible(sides)) {
    return true;
  }
  // When a later appointment replaces the day chosen on promotion,
  // scheduleWrites lets us keep the change of parent in the remote op.
  if (
    !fieldOps(localOps).every(
      (op) =>
        isChangesShapedOp(op, payloadKey, entityId) ||
        (isScheduleForTimeOp(op) &&
          remoteOps.some((other) => isDayOnlyPromotion(other, entityId))),
    )
  ) {
    return false;
  }
  return !localWinningFieldGroups(sides).some(({ changes }) =>
    REMINDER_FIELDS.some((field) => field in changes && changes[field] === undefined),
  );
};

/**
 * One side's fields, op by op in order. A task done toggle also carries the
 * `doneOn` its reducer derives, as the op converter does for replay
 * (`addReplaySafeDoneFields`): the op's timestamp when it sets `isDone`
 * without one, a clear when it unsets it. A patch applies fields, not
 * reducers, so without this the resolving device and a restart would differ.
 */
const sideChanges = (
  ops: Operation[],
  { payloadKey, entityId }: FieldPatchSides,
  otherSide: Operation[],
): Record<string, unknown> => {
  const changes: Record<string, unknown> = {};
  for (const op of fieldOps(ops)) {
    const opChanges = mergeChangedFields([op], payloadKey, entityId);
    // The promotion chose a day on an untimed task. Only a concurrent
    // appointment needs clearing. Declaring clears otherwise would force a
    // whole-task replacement even for two renames, losing unrelated edits.
    if (
      isDayOnlyPromotion(op, entityId) &&
      otherSide.some((other) => isAppointment(other, entityId))
    ) {
      opChanges['dueWithTime'] = undefined;
      opChanges['remindAt'] = undefined;
    }
    if (
      op.actionType === ActionType.TASK_SHARED_UPDATE &&
      'isDone' in opChanges &&
      !('doneOn' in opChanges)
    ) {
      opChanges['doneOn'] =
        opChanges['isDone'] === true && Number.isFinite(op.timestamp)
          ? op.timestamp
          : undefined;
    }
    Object.assign(changes, opChanges);
  }
  return changes;
};

interface WriteStamp {
  timestamp: number;
  clientId: string;
}

/** The planner's order: timestamp, then clientId (`planLwwConflictResolutions`). */
const isNewer = (a: WriteStamp, b: WriteStamp | undefined): boolean =>
  !b ||
  a.timestamp > b.timestamp ||
  (a.timestamp === b.timestamp && a.clientId > b.clientId);

/**
 * When the remote side last wrote `field`, or undefined if it never did: a
 * readable op writes the fields of its change, a `'patch'` row its keys, a
 * `'replace'` row every field.
 */
const latestRemoteWrite = (
  sides: FieldPatchSides,
  field: string,
): WriteStamp | undefined => {
  const { localOps, remoteOps, entityId } = sides;
  let latest: WriteStamp | undefined;
  for (const op of remoteOps) {
    const writes = isEntityRow(op, entityId)
      ? (rowFields(op)?.includes(field) ?? true)
      : field in sideChanges([op], sides, localOps);
    if (writes && isNewer(op, latest)) {
      latest = { timestamp: op.timestamp, clientId: op.clientId };
    }
  }
  return latest;
};

/**
 * Per-field last-writer-wins (#10422): the local fields whose latest local
 * write is newer than every remote write of the same field, grouped by the
 * local op that wrote them, oldest first. Each group is re-sent at that op's
 * own timestamp, so no field ever travels at a time it was not written; the
 * remote side applies as itself. A side-level winner instead re-sent the other
 * side's older fields at the newest time, and they beat a third device's newer
 * edit of them.
 *
 * Symmetric like the planner: two resolvers of the same two sides assign each
 * field to the same side, and each re-sends only its own.
 */
export const localWinningFieldGroups = (
  sides: FieldPatchSides,
): { timestamp: number; changes: Record<string, unknown> }[] => {
  const { localOps, remoteOps } = sides;
  const latestLocal = new Map<string, Operation>();
  for (const op of fieldOps(localOps)) {
    for (const field of Object.keys(sideChanges([op], sides, remoteOps))) {
      latestLocal.set(field, op);
    }
  }
  const groups = new Map<Operation, Record<string, unknown>>();
  for (const [field, op] of latestLocal) {
    if (!isNewer(op, latestRemoteWrite(sides, field))) continue;
    const changes = groups.get(op) ?? {};
    changes[field] = sideChanges([op], sides, remoteOps)[field];
    groups.set(op, changes);
  }
  return [...groups]
    .map(([op, changes]) => ({ op, changes }))
    .filter(({ changes }) => Object.keys(changes).some((f) => !NOISE_FIELDS.has(f)))
    .sort((x, y) => x.op.timestamp - y.op.timestamp)
    .map(({ op, changes }) => ({ timestamp: op.timestamp, changes }));
};

/**
 * The re-sends of a per-field resolution (`localWinningFieldGroups`), or
 * undefined for the whole-entity path: the conflict is not eligible, or no
 * local field won and no local time delta needs keeping (#10408). In the
 * second case the entity resolves by the ONE plan of all its conflicts
 * (#12367), whose remote win applies the same ops without a new one.
 */
export const fieldPatchGroups = (
  sides: FieldPatchSides,
): ReturnType<typeof localWinningFieldGroups> | undefined => {
  if (!isFieldPatchEligible(sides)) return undefined;
  const groups = localWinningFieldGroups(sides);
  return groups.length > 0 || sides.localOps.some(isSyncTimeSpentOp) ? groups : undefined;
};

/**
 * The re-sends for ONE full `'replace'` snapshot, for a promotion planned for
 * today that beats an older appointment of a side that also edited the task.
 * Released clients clear the reminder of the appointment only from a snapshot
 * (`REMINDER_FIELDS`). Without such edits the whole-entity path already sends
 * one. Ordinary edits may overlap each other (the latest rename wins), but must
 * be independent of the promotion and its timing.
 */
export const promotionSnapshotGroups = (
  sides: FieldPatchSides,
): ReturnType<typeof localWinningFieldGroups> | undefined => {
  const { localOps, remoteOps, entityId, payloadKey } = sides;
  const promotion = localOps.find((op) => isDayOnlyPromotion(op, entityId));
  // Also covers a tag typed together with the time, which `edits` leaves out.
  if (!promotion || isPromotionBesideTagWrite(localOps, remoteOps, sides))
    return undefined;
  const remoteEdits = remoteOps.filter((op) => !isAppointment(op, entityId));
  if (!remoteEdits.length) return undefined;
  const edits = [...localOps.filter((op) => op !== promotion), ...remoteEdits];
  const edited = mergeChangedFields(edits, payloadKey, entityId);
  if (
    'dueWithTime' in edited ||
    'remindAt' in edited ||
    ![...localOps, ...remoteOps].every((op) =>
      writesNoTaskTime(op, payloadKey, entityId),
    ) ||
    edits.some(
      (op) =>
        op.actionType !== ActionType.TASK_SHARED_UPDATE ||
        !isChangesShapedOp(op, payloadKey, entityId),
    ) ||
    !isDisjointMergeEligible({ ...sides, localOps: [promotion], remoteOps: edits })
  )
    return undefined;

  // The promotion must beat the appointment, even if a later rename wins
  // the entity as a whole. Only the promotion can clear this field here.
  const groups = localWinningFieldGroups(sides);
  return groups.some(
    ({ changes }) => 'dueWithTime' in changes && changes['dueWithTime'] === undefined,
  )
    ? groups
    : undefined;
};

/**
 * Types without a RECREATE_FALLBACK whose per-field resolution re-sends ONE
 * full `'replace'` snapshot of the merged entity instead of `'patch'` rows
 * (#10958). Every released client (v18.15.0 on) already receives whole-entity
 * replace snapshots for these types and applies them with `setOne`, or
 * `addOne` when it applied a concurrent delete, so the entity it recreates is
 * whole: a partial patch would be added raw, invalid, with no repair rule.
 *
 * Admission needs a user-reported loss (fix intake), an adapter entity, and
 * no derived upkeep on LWW apply: NOTE stays out (#10393 decision 4).
 */
export const MERGED_SNAPSHOT_TYPES: ReadonlySet<EntityType> = new Set<EntityType>([
  'TASK_REPEAT_CFG',
]);

/**
 * The entity a merged replacement re-sends, or undefined for
 * whole-entity LWW: the state on the resolving device after the remote ops
 * apply and the local fields that won are patched on top, without cleared
 * fields (a replace drops them).
 *
 * The remote side must be readable ops only: an LWW row's values are never
 * read (#10393 decision 5), so the snapshot could not carry them and would
 * overwrite them on every device.
 */
export const mergedSnapshotState = (
  current: Record<string, unknown>,
  sides: FieldPatchSides,
  groups: ReturnType<typeof localWinningFieldGroups>,
): Record<string, unknown> | undefined => {
  const { remoteOps, localOps } = sides;
  if (groups.length === 0 || remoteOps.some((op) => isLwwUpdatePayload(op.payload))) {
    return undefined;
  }
  const merged: Record<string, unknown> = {
    ...current,
    ...sideChanges(remoteOps, sides, localOps),
    ...Object.assign({}, ...groups.map(({ changes }) => changes)),
  };
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  );
};

/**
 * One conflict per entity: detection emits one conflict per remote op, all
 * sharing the entity's pending local ops. Two resolvers with staggered
 * batches must build a patch from the SAME two sides, so an entity's
 * conflicts are resolved together (ops deduplicated by id, in their order).
 */
export const aggregateEntityConflict = (conflicts: EntityConflict[]): EntityConflict => {
  const unique = (ops: Operation[]): Operation[] => [
    ...new Map(ops.map((op) => [op.id, op])).values(),
  ];
  return {
    ...conflicts[0],
    localOps: unique(conflicts.flatMap((conflict) => conflict.localOps)),
    remoteOps: unique(conflicts.flatMap((conflict) => conflict.remoteOps)),
  };
};

/**
 * The local `syncTimeSpent` deltas of patched conflicts. They are not
 * rejected: rejecting one and re-sending a copy would add the time twice on
 * restart, since replay is status-blind. They stay pending with their original
 * ID and payload. File providers retain the clock too; SuperSync can rebase
 * with authenticated receipt recovery when an upload response was lost.
 */
export const keptLocalTimeDeltas = (
  conflicts: EntityConflict[],
): { opIds: Set<string>; clockToDominate: VectorClock } => {
  const opIds = new Set<string>();
  let clockToDominate: VectorClock = {};
  for (const { localOps, remoteOps } of conflicts) {
    const deltas = localOps.filter(isSyncTimeSpentOp);
    if (deltas.length === 0) continue;
    deltas.forEach((op) => opIds.add(op.id));
    for (const remote of remoteOps) {
      clockToDominate = mergeVectorClocks(clockToDominate, remote.vectorClock);
    }
  }
  return { opIds, clockToDominate };
};

/**
 * Kept deltas SuperSync re-clocks eagerly: beside merged patches and readable
 * remote wins. Undefined when there is none.
 */
export const keptTimeDeltasToRebase = (
  merged: { conflict: EntityConflict }[],
  resolutions: { conflict: EntityConflict; winner: 'local' | 'remote' }[],
): { opIds: Set<string>; clockToDominate: VectorClock } | undefined => {
  const kept = keptLocalTimeDeltas([
    ...merged.map((m) => m.conflict),
    ...timeDeltasSurvivingRemoteWins(resolutions, 'task'),
  ]);
  return kept.opIds.size > 0 ? kept : undefined;
};

type OpLogAppender = Pick<
  OperationLogStoreService,
  'appendBatchSkipDuplicates' | 'appendMixedSourceBatchSkipDuplicates'
>;
type RebaseKept = NonNullable<
  Parameters<OperationLogStoreService['appendMixedSourceBatchSkipDuplicates']>[1]
>['rebaseKept'];

/**
 * Writes LWW remote winners as pending rows. With `rebaseKept`, the kept deltas
 * re-clock in the same commit: a crash between two commits would leave a stale
 * delta that the server rejects and folds into an absolute update (#10614).
 */
export const appendRemoteWinners = async (
  store: OpLogAppender,
  ops: Operation[],
  rebaseKept: RebaseKept,
): Promise<MixedSourceWrittenOperation[]> => {
  const options = { pendingApply: true };
  if (rebaseKept) {
    const batch = { ops, source: 'remote' as const, options };
    return (await store.appendMixedSourceBatchSkipDuplicates([batch], { rebaseKept }))
      .written;
  }
  const { writtenOps, seqs } = await store.appendBatchSkipDuplicates(
    ops,
    'remote',
    options,
  );
  return writtenOps.map((op, i) => ({ op, seq: seqs[i], source: 'remote' }));
};

/**
 * Conflicts whose local time deltas survive LWW, each narrowed
 * to those deltas for `keptLocalTimeDeltas` (decision 7, D10, #10378). Every
 * op of a TASK conflict is a `syncTimeSpent` delta or writes no time field
 * (`writesNoTaskTime`), so the winner leaves the deltas' time as it is: they
 * stay pending unchanged, while the side's other ops lose as before. A delta
 * a remote op's clock covers loses too: the remote device
 * had seen it, so it was delivered and counts once already (a lost upload
 * response). A clock can also cover a delta by inherited knowledge only
 * (D10 refined, case 3); no trace has
 * shown that losing time, since a concurrent op of the same crossing keeps
 * the delta (time-delta-kept-beside-timeless-winner.integration.spec.ts).
 * Eligible local snapshots omit time and keep their deltas too. Timeless patch
 * rows qualify by keys; replacements and other time writers retain whole-entity LWW.
 */
export const timeDeltasSurvivingLww = (
  resolutions: { conflict: EntityConflict; winner: 'local' | 'remote' }[],
  payloadKey: string,
  nonConflictingOps: Operation[] = [],
): EntityConflict[] => {
  const eligible = timePreservingTaskIds(
    resolutions.map((resolution) => resolution.conflict),
    nonConflictingOps,
  );
  return resolutions.flatMap(({ conflict, winner }) => {
    const { entityId, localOps, remoteOps } = conflict;
    const isTimeless = (op: Operation): boolean =>
      isSyncTimeSpentOp(op) ||
      writesNoTaskTime(op, payloadKey, entityId) ||
      (eligible.has(entityId) && isTimelessTaskPatch(op, entityId));
    if (
      (winner !== 'remote' && !eligible.has(entityId)) ||
      conflict.entityType !== 'TASK' ||
      remoteOps.length === 0 ||
      ![...localOps, ...remoteOps].every(isTimeless)
    ) {
      return [];
    }
    const deltas = localOps.filter(
      (op) =>
        isSyncTimeSpentOp(op) &&
        (winner === 'local' ||
          remoteOps.every(
            (remote) =>
              compareVectorClocks(op.vectorClock, remote.vectorClock) ===
              VectorClockComparison.CONCURRENT,
          )),
    );
    return deltas.length > 0 ? [{ ...conflict, localOps: deltas }] : [];
  });
};

/**
 * Eager rebasing is narrower than keeping a delta pending: only readable remote
 * winners commute here. Moving a delta past its local-win snapshot can cause the
 * server to reject that snapshot and replace additive history with absolute time.
 * Opaque timeless rows retain the ordinary rejection path too.
 */
export const timeDeltasSurvivingRemoteWins = (
  resolutions: { conflict: EntityConflict; winner: 'local' | 'remote' }[],
  payloadKey: string,
): EntityConflict[] =>
  timeDeltasSurvivingLww(
    resolutions.filter(
      ({ conflict, winner }) =>
        winner === 'remote' &&
        [...conflict.localOps, ...conflict.remoteOps].every(
          (op) =>
            isSyncTimeSpentOp(op) || writesNoTaskTime(op, payloadKey, conflict.entityId),
        ),
    ),
    payloadKey,
  );

/**
 * `SupersededOperationResolverService`: the fields a server-rejected group of
 * one entity's local ops wrote, when a patch can carry all of them, else
 * undefined (whole-entity snapshot as before). The resolver re-emits exactly
 * these fields from current state, so a rejected edit no longer overwrites
 * fields it never touched on every other device (#10379).
 *
 * Only readable single-entity field updates of a type with a
 * RECREATE_FALLBACK qualify: no delete, no opaque op (which includes LWW
 * resolution rows, decision 5) and no additive time op, whose value must not
 * become an absolute patch here.
 */
export const supersededPatchFields = (
  ops: Operation[],
  entityType: EntityType,
  payloadKey: string,
  entityId: string,
): string[] | undefined => {
  if (
    !RECREATE_FALLBACK[entityType] ||
    ops.length === 0 ||
    ops.some(
      (op) =>
        op.opType !== OpType.Update ||
        isMultiEntityOperation(op) ||
        isAdditiveTimeOp(op) ||
        isOpaqueChangeOp(op, payloadKey, entityId) ||
        !isChangesShapedOp(op, payloadKey, entityId),
    )
  ) {
    return undefined;
  }
  const written = mergeChangedFields(ops, payloadKey, entityId);
  // As on the conflict path: a reminder clear keeps the whole-entity snapshot
  // (v18.15.0–v18.21.x ignore `clearedFields`, decision 3), and a done toggle
  // carries the `doneOn` its reducer derived (`sideChanges`).
  if (REMINDER_FIELDS.some((field) => field in written && written[field] === undefined)) {
    return undefined;
  }
  const fields = Object.keys(written);
  return 'isDone' in written && !('doneOn' in written) ? [...fields, 'doneOn'] : fields;
};

/**
 * #10260: pending readable edits that lost whole-entity LWW to remote ops on
 * this entity the field patch cannot read: an LWW resolution row another
 * device built (no re-merge, #10393 decision 5) or an opaque op such as
 * `planTasksForToday`, also one planning several tasks (decision 6). The
 * plain remote-win path rejects the local ops, and their fields stay on this
 * device only (#11184: a done lost to another device's add to today never
 * reached it).
 *
 * The winners still apply as themselves; nothing reads their payload. Returns
 * the fields to re-emit, read from state AFTER they applied: those still
 * holding the local ops' values survived and must upload; the winners
 * overwrote the others, and re-sending those would only echo them. Undefined
 * when nothing survived, a winner deletes (whole-entity path), or the local
 * side is not readable (`supersededPatchFields`).
 * A local time delta is never a field of the patch (#10408): kept, it stays
 * pending as it is; losing, it is rejected with the edits.
 *
 * The local side may hold this device's own pending `'patch'` rows: re-sends
 * of an earlier resolution that never uploaded (sync killed or failed before
 * the upload, #11184). Their fields are this device's edits, so they count as
 * readable here; a `'replace'` snapshot keeps the whole-entity path.
 *
 * A local plan for today is opaque, so it is read apart from the other edits.
 * When it plans this task alone and no remote op writes its fields
 * (`isPlanForTodayBesideDisjointUpdates`), its `dueDay` is re-sent from state
 * (#12280); its reminder clears are not. Otherwise, e.g. when another device
 * tracking the same task also auto-planned it, only the plan is dropped: the
 * edits beside it still re-send (#12609).
 */
export const survivingLocalFields = (
  conflict: EntityConflict,
  entityState: Record<string, unknown>,
  payloadKey: string,
): Record<string, unknown> | undefined => {
  const { localOps, remoteOps, entityType, entityId } = conflict;
  const plans = localOps.filter(
    (op) => op.actionType === ActionType.TASK_SHARED_PLAN_FOR_TODAY,
  );
  const isPlanSurviving =
    plans.length > 0 &&
    isPlanForTodayBesideDisjointUpdates({
      localOps: plans,
      remoteOps,
      payloadKey,
      entityId,
    });
  const readable = localOps.filter((op) => !isAdditiveTimeOp(op) && !plans.includes(op));
  const edits = readable.filter((op) => !isEntityRow(op, entityId));
  const written = writtenByLocalSide(readable, payloadKey, entityId);
  if (
    !written ||
    !RECREATE_FALLBACK[entityType] ||
    remoteOps.some((op) => op.opType === OpType.Delete) ||
    (edits.length > 0 && !supersededPatchFields(edits, entityType, payloadKey, entityId))
  ) {
    return undefined;
  }
  const surviving = Object.keys(written).filter(
    (field) => !NOISE_FIELDS.has(field) && deepEqual(entityState[field], written[field]),
  );
  if (
    isPlanSurviving &&
    entityState['dueDay'] !== undefined &&
    !surviving.includes('dueDay')
  ) {
    surviving.push('dueDay');
  }
  if (surviving.length === 0) return undefined;
  // A surviving done toggle carries its derived `doneOn` (`sideChanges`).
  const fields = surviving.includes('isDone') ? [...surviving, 'doneOn'] : surviving;
  return Object.fromEntries(fields.map((field) => [field, entityState[field]]));
};

/**
 * The fields the local ops wrote, in op order, reading an own `'patch'` row
 * by its defined keys and declared clears. Undefined for a `'replace'` row or
 * a row that clears a reminder field (as `supersededPatchFields` refuses such
 * clears).
 */
const writtenByLocalSide = (
  ops: Operation[],
  payloadKey: string,
  entityId: string,
): Record<string, unknown> | undefined => {
  const written: Record<string, unknown> = {};
  for (const op of ops) {
    if (!isEntityRow(op, entityId)) {
      Object.assign(written, mergeChangedFields([op], payloadKey, entityId));
      continue;
    }
    const values = extractActionPayload(op.payload);
    // The re-send lists its undefined keys as clears; an undeclared one is an
    // accident of the producer (e.g. `parentId` on a root task), not a clear.
    const fields = rowFields(op)?.filter(
      (field) => values[field] !== undefined || clearedFieldsOf(op).includes(field),
    );
    if (!fields) return undefined;
    for (const field of fields) written[field] = values[field];
    if (
      REMINDER_FIELDS.some(
        (field) => fields.includes(field) && values[field] === undefined,
      )
    ) {
      return undefined;
    }
  }
  return written;
};

/**
 * One `survivingLocalFields` patch per entity whose losing local ops are all
 * pending (a no-pending crossing's retained ops already uploaded). Pending
 * includes the time deltas kept beside a remote win: they stay as they are and
 * the patch never carries them (`survivingLocalFields` skips additive time).
 */
export const buildSurvivingFieldPatches = async (
  resolutions: { conflict: EntityConflict; winner: 'local' | 'remote' }[],
  pendingOpIds: Set<string>,
  deps: {
    getState: (entityType: EntityType, entityId: string) => Promise<unknown>;
    payloadKeyFor: (entityType: EntityType) => string;
    createPatch: (conflict: EntityConflict, fields: Record<string, unknown>) => Operation;
  },
): Promise<Operation[]> => {
  const patches: Operation[] = [];
  const seen = new Set<string>();
  for (const { conflict, winner } of resolutions) {
    const key = `${conflict.entityType}:${conflict.entityId}`;
    if (
      winner !== 'remote' ||
      seen.has(key) ||
      !conflict.localOps.every((op) => pendingOpIds.has(op.id))
    ) {
      continue;
    }
    seen.add(key);
    const state = await deps.getState(conflict.entityType, conflict.entityId);
    const fields =
      state !== null && typeof state === 'object'
        ? survivingLocalFields(
            conflict,
            state as Record<string, unknown>,
            deps.payloadKeyFor(conflict.entityType),
          )
        : undefined;
    if (fields) patches.push(deps.createPatch(conflict, fields));
  }
  return patches;
};

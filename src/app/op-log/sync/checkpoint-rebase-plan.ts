import { deepEqual } from '@sp/sync-core';
import type {
  CheckpointPendingEdit,
  CheckpointReviewItem,
} from '../core/checkpoint-rebase.types';
import { OpType, type Operation } from '../core/operation.types';

export interface CheckpointEditPlan {
  replay?: true;
  fields?: Record<string, unknown>;
  review: CheckpointReviewItem[];
}

export const checkpointReceiptMatches = (
  pending: Operation,
  remote: Operation,
): boolean =>
  pending.id === remote.id &&
  pending.clientId === remote.clientId &&
  pending.opType === remote.opType &&
  pending.entityType === remote.entityType &&
  pending.entityId === remote.entityId &&
  pending.actionType === remote.actionType &&
  pending.vectorClock[pending.clientId] === remote.vectorClock[remote.clientId] &&
  deepEqual(pending.payload, remote.payload);

/** Collapse consecutive absolute writes of the same item before checking overlap. */
export const collectCheckpointEditRuns = (
  pending: readonly CheckpointPendingEdit[],
  receipts: ReadonlyMap<string, Operation>,
): CheckpointPendingEdit[] => {
  const grouped: CheckpointPendingEdit[] = [];
  for (const candidate of pending) {
    const receipt = receipts.get(candidate.op.id);
    if (receipt && checkpointReceiptMatches(candidate.op, receipt)) continue;
    const previous = grouped.at(-1);
    const last = previous?.checkpointBasis;
    const next = candidate.checkpointBasis;
    if (
      previous &&
      last &&
      next &&
      previous.op.opType === OpType.Update &&
      candidate.op.opType === OpType.Update &&
      !last.timeDelta &&
      !next.timeDelta &&
      !previous.checkpointSent &&
      !candidate.checkpointSent &&
      !receipts.has(previous.op.id) &&
      !receipt &&
      previous.op.clientId === candidate.op.clientId &&
      previous.op.entityType === candidate.op.entityType &&
      previous.op.entityId === candidate.op.entityId &&
      deepEqual(last.afterEntity, next.beforeEntity)
    ) {
      const edits = new Map(last.edits.map((edit) => [edit.field, edit]));
      if (
        next.edits.every((edit) => {
          const prior = edits.get(edit.field);
          return !prior || deepEqual(prior.after, edit.before);
        })
      ) {
        for (const edit of next.edits) {
          const prior = edits.get(edit.field);
          edits.set(edit.field, prior ? { ...edit, before: prior.before } : edit);
        }
        grouped[grouped.length - 1] = {
          ...candidate,
          earlierOps: [...(previous.earlierOps ?? []), previous.op],
          checkpointBasis: { ...next, edits: [...edits.values()] },
        };
        continue;
      }
    }
    grouped.push(candidate);
  }
  return grouped;
};

export const planCheckpointEdit = (
  pending: CheckpointPendingEdit,
  remote: Record<string, unknown> | null | undefined,
  historyVerified: boolean,
): CheckpointEditPlan => {
  const { op, checkpointBasis: basis, checkpointSent } = pending;
  const hold = (reason: CheckpointReviewItem['reason']): CheckpointEditPlan => ({
    review: [{ id: op.id, pending, reason, remote }],
  });
  if (!historyVerified || !basis || checkpointSent || remote === undefined) {
    return hold('unverified');
  }
  if (op.opType === OpType.Create) {
    return remote === null ? { replay: true, review: [] } : hold('entity');
  }
  if (op.opType === OpType.Delete) {
    return remote && deepEqual(remote, basis.beforeEntity)
      ? { replay: true, review: [] }
      : hold('entity');
  }
  if (op.opType !== OpType.Update) return hold('unverified');
  if (remote === null || remote['created'] !== basis.beforeEntity?.['created']) {
    return hold('entity');
  }
  if (basis.timeDelta) {
    const time = remote['timeSpentOnDay'] as Record<string, unknown> | undefined;
    // A snapshot cannot distinguish an absolute correction from a remote
    // timer delta. Replay only when the affected day's value is unchanged.
    return (time?.[basis.timeDelta.day] ?? 0) === basis.timeDelta.before &&
      remote['parentId'] === basis.beforeEntity?.['parentId']
      ? { replay: true, review: [] }
      : hold('unverified');
  }
  const fields: Record<string, unknown> = {};
  const review: CheckpointReviewItem[] = [];
  for (const edit of basis.edits) {
    if (deepEqual(edit.before, edit.after)) continue;
    const value = remote[edit.field];
    if (deepEqual(value, edit.after)) continue;
    if (deepEqual(value, edit.before)) {
      fields[edit.field] = edit.after;
    } else {
      review.push({
        id: `${op.id}:${edit.field}`,
        pending,
        reason: 'field',
        edit,
        remote: value,
      });
    }
  }
  return { ...(Object.keys(fields).length ? { fields } : {}), review };
};

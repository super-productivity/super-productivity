import { Injectable, inject } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { deepEqual } from '@sp/sync-core';
import { checkpointEntity } from '../capture/checkpoint-rebase-basis';
import type {
  CheckpointEditBasis,
  CheckpointPendingEdit,
  CheckpointReviewItem,
} from '../core/checkpoint-rebase.types';
import { toLwwUpdateActionType } from '../core/lww-update-action-types';
import { OpType, type Operation, type VectorClock } from '../core/operation.types';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { CURRENT_SCHEMA_VERSION } from '../persistence/schema-migration.service';
import { incrementVectorClock, mergeVectorClocks } from '../../core/util/vector-clock';
import { OperationApplierService } from '../apply/operation-applier.service';
import { clearedFieldsProps } from '../../util/cleared-update-fields';
import { uuidv7 } from '../../util/uuid-v7';
import { collectCheckpointEditRuns, planCheckpointEdit } from './checkpoint-rebase-plan';

@Injectable({ providedIn: 'root' })
export class CheckpointRebaseService {
  private readonly store = inject(Store);
  private readonly ops = inject(OperationLogStoreService);
  private readonly applier = inject(OperationApplierService);

  /** Runs under the rebuild lock. No generated op can upload before it completes. */
  async restore(
    pending: readonly CheckpointPendingEdit[],
    received: readonly Operation[],
    historyVerified: boolean,
    remoteClock: VectorClock,
  ): Promise<CheckpointReviewItem[]> {
    const receipts = new Map(received.map((op) => [op.id, op]));
    const review = new Map<string, CheckpointReviewItem>();
    const unverifiedEntities = new Set<string>();
    for (const entry of collectCheckpointEditRuns(pending, receipts)) {
      const { op } = entry;
      const target = JSON.stringify([op.entityType, op.entityId]);
      const state = await firstValueFrom(this.store);
      const remote = op.entityId
        ? checkpointEntity(state, op.entityType, op.entityId)
        : undefined;
      const plan = planCheckpointEdit(
        entry,
        remote,
        historyVerified && !receipts.has(op.id) && !unverifiedEntities.has(target),
      );
      if (plan.review.some((item) => item.reason === 'unverified'))
        unverifiedEntities.add(target);
      for (const item of plan.review) {
        const key = item.edit
          ? JSON.stringify([op.entityType, op.entityId, item.edit.field])
          : item.id;
        const previous = review.get(key);
        if (
          previous?.edit &&
          item.edit &&
          deepEqual(previous.edit.after, item.edit.before)
        ) {
          review.set(key, {
            ...item,
            edit: { ...item.edit, before: previous.edit.before },
          });
        } else {
          review.set(key, item);
        }
      }
      if (plan.fields && remote) {
        await this.applyPatch(op, plan.fields, remote, remoteClock, true);
      } else if (plan.replay && this._referencesExist(entry, state)) {
        await this._appendAndApply(op, entry.checkpointBasis, remoteClock, true);
      } else if (plan.replay) {
        review.set(op.id, { id: op.id, pending: entry, reason: 'entity', remote });
      }
    }
    return [...review.values()];
  }

  async applyPatch(
    original: Operation,
    fields: Record<string, unknown>,
    base: Record<string, unknown>,
    remoteClock: VectorClock = {},
    replay = false,
  ): Promise<void> {
    const identity = { id: original.entityId, created: base['created'] };
    const basis: CheckpointEditBasis = {
      beforeEntity: identity,
      afterEntity: identity,
      edits: Object.entries(fields).map(([field, after]) => ({
        field,
        before: base[field],
        after,
      })),
    };
    await this._appendAndApply(
      {
        ...original,
        opType: OpType.Update,
        actionType: toLwwUpdateActionType(original.entityType),
        payload: {
          actionPayload: { id: original.entityId, ...fields },
          entityChanges: [],
          lwwUpdateMode: 'patch',
          ...clearedFieldsProps(fields),
        },
      },
      basis,
      remoteClock,
      replay,
    );
  }

  private async _appendAndApply(
    original: Operation,
    checkpointBasis: CheckpointEditBasis | undefined,
    remoteClock: VectorClock,
    replay: boolean,
  ): Promise<void> {
    const op: Operation = {
      ...original,
      id: uuidv7(),
      timestamp: Date.now(),
      schemaVersion: CURRENT_SCHEMA_VERSION,
      vectorClock: incrementVectorClock(
        mergeVectorClocks((await this.ops.getVectorClock()) ?? {}, remoteClock),
        original.clientId,
      ),
    };
    await this.ops.appendWithVectorClockOverwrite(op, 'local', {
      checkpointBasis,
      ...(replay ? { checkpointReplay: true } : {}),
    });
    const applied = await this.applier.applyOperations([op], {
      skipDeferredLocalActions: true,
    });
    if (applied.failedOp || applied.appliedOps.length !== 1) {
      throw new Error('Checkpoint rebase could not replay a local edit.');
    }
  }

  private _referencesExist(entry: CheckpointPendingEdit, state: unknown): boolean {
    const entity = entry.checkpointBasis?.afterEntity;
    if (!entity) return true;
    const ids = (key: string): string[] => {
      const value = entity[key];
      return typeof value === 'string'
        ? [value]
        : Array.isArray(value)
          ? value.filter((id) => typeof id === 'string')
          : [];
    };
    return (
      ids('projectId').every((id) => !!checkpointEntity(state, 'PROJECT', id)) &&
      ids('parentId').every((id) => !!checkpointEntity(state, 'TASK', id)) &&
      ids('sectionId').every((id) => !!checkpointEntity(state, 'SECTION', id)) &&
      ids('tagIds').every((id) => !!checkpointEntity(state, 'TAG', id)) &&
      [...ids('taskIds'), ...ids('backlogTaskIds'), ...ids('subTaskIds')].every(
        (id) => !!checkpointEntity(state, 'TASK', id),
      )
    );
  }
}

import { deepEqual, extractUpdateChanges } from '@sp/sync-core';
import type { CheckpointEditBasis } from '../core/checkpoint-rebase.types';
import { getEntityConfig } from '../core/entity-registry';
import { ActionType, OpType, type EntityType } from '../core/operation.types';
import type { PersistentAction } from '../core/persistent-action.interface';

const bases = new WeakMap<PersistentAction, CheckpointEditBasis>();
const metadata = new Set(['id', 'created', 'modified', 'lastModified']);

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** undefined means this model is unavailable, rather than a missing entity. */
export const checkpointEntity = (
  state: unknown,
  entityType: EntityType,
  id: string,
): Record<string, unknown> | null | undefined => {
  const config = getEntityConfig(entityType);
  if (config?.storagePattern !== 'adapter' || !config.featureName) return undefined;
  const entities = record(record(record(state)?.[config.featureName])?.['entities']);
  return entities ? (record(entities[id]) ?? null) : undefined;
};

/** Intent-bearing, cross-model fields need their own replay rules. */
const structuralFields = new Set([
  'parentId',
  'projectId',
  'sectionId',
  'tagIds',
  'taskIds',
  'backlogTaskIds',
  'subTaskIds',
  'timeSpent',
  'timeSpentOnDay',
  'issueId',
  'issueProviderId',
]);

export const captureCheckpointBasis = (
  action: PersistentAction,
  beforeState: unknown,
  afterState: unknown,
): void => {
  const { entityType, entityId, entityIds, opType, isBulk } = action.meta;
  if (!entityId || isBulk || (entityIds && entityIds.length !== 1)) return;
  const before = checkpointEntity(beforeState, entityType, entityId);
  const after = checkpointEntity(afterState, entityType, entityId);
  if (action.type === ActionType.TIME_TRACKING_SYNC_TIME_SPENT && before) {
    const { date, duration } = action as { date?: unknown; duration?: unknown };
    if (typeof date === 'string' && typeof duration === 'number' && duration > 0) {
      // Local ticks already contributed to the task's day total.
      const current = record(before['timeSpentOnDay'])?.[date];
      if (
        typeof current === 'number' &&
        Number.isFinite(current) &&
        current >= duration
      ) {
        const identity = {
          id: entityId,
          created: before['created'],
          parentId: before['parentId'],
        };
        bases.set(action, {
          beforeEntity: identity,
          afterEntity: identity,
          edits: [],
          timeDelta: { day: date, before: current - duration },
        });
      }
    }
    return;
  }
  if (before === undefined || after === undefined || before === after) return;

  if (
    (opType === OpType.Create && before === null && after) ||
    (opType === OpType.Delete && before && after === null)
  ) {
    bases.set(action, { beforeEntity: before, afterEntity: after, edits: [] });
    return;
  }
  if (opType !== OpType.Update || !before || !after) return;

  const key = getEntityConfig(entityType)?.payloadKey;
  const update = key && extractUpdateChanges(action, key, entityId);
  if (!update) return;

  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (field) => !metadata.has(field) && !deepEqual(before[field], after[field]),
  );
  if (
    !fields.length ||
    fields.some((field) => structuralFields.has(field) || !Object.hasOwn(update, field))
  )
    return;
  bases.set(action, {
    beforeEntity: { id: entityId, created: before['created'] },
    afterEntity: { id: entityId, created: after['created'] },
    edits: fields.map((field) => ({ field, before: before[field], after: after[field] })),
  });
};

export const getCheckpointBasis = (
  action: PersistentAction,
): CheckpointEditBasis | undefined => bases.get(action);

import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { LocalRestApiResponsePayload } from '../../../../electron/shared-with-frontend/local-rest-api.model';
import { createErrorResponse } from '../../core/electron/local-rest-api-response';
import { canHoldNested, nestedChildrenOf } from '../../util/nested-task';
import { selectTaskEntities } from './store/task.selectors';
import { Task } from './task.model';

export const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

/**
 * Reads and removes `nestedUnderId` from writable fields: `undefined` when the
 * key was absent (leave the link alone), `null` for an explicit null/undefined
 * value (clear it), otherwise the given string.
 */
export const extractNestedUnderId = (fields: {
  nestedUnderId?: string | null;
}): string | null | undefined => {
  const isPresent = hasOwn(fields, 'nestedUnderId');
  const value = fields.nestedUnderId ?? null;
  delete fields.nestedUnderId;
  return isPresent ? value : undefined;
};

/** Whether a PATCH actually changes the stored `nestedUnderId` link. */
const isNestedUnderChange = (
  nestedUnderId: string | null | undefined,
  task: { nestedUnderId?: string | null },
): nestedUnderId is string | null =>
  nestedUnderId !== undefined && (task.nestedUnderId ?? null) !== nestedUnderId;

/**
 * Whether validation gets past the input checks to the entity lookup, so the
 * entity selector is only read when it is needed (and works when it is not).
 */
const needsEntityLookup = (
  nestedUnderId: string | null,
  parentId: string | undefined,
): nestedUnderId is string =>
  nestedUnderId !== null && !!nestedUnderId.trim() && !!parentId;

/**
 * Validates a `nestedUnderId` value against the current task entities. Returns
 * the error response to send, or undefined when the link is allowed.
 */
export const validateNestedUnderId = (
  requestId: string,
  nestedUnderId: string | null,
  parentId: string | undefined,
  entities: Record<string, Task | undefined>,
  taskId?: string,
): LocalRestApiResponsePayload | undefined => {
  if (nestedUnderId === null) {
    return undefined;
  }
  if (!nestedUnderId.trim()) {
    return createErrorResponse(
      requestId,
      400,
      'INVALID_INPUT',
      'nestedUnderId must be a non-empty string or null',
    );
  }
  if (!parentId) {
    return createErrorResponse(
      requestId,
      400,
      'INVALID_INPUT',
      'nestedUnderId is only allowed on subtasks with a parentId',
    );
  }
  const target = entities[nestedUnderId];
  if (!target || target.id !== nestedUnderId) {
    return createErrorResponse(
      requestId,
      404,
      'TASK_NOT_FOUND',
      `Nested target task ${nestedUnderId} not found`,
    );
  }
  if (taskId && target.id === taskId) {
    return createErrorResponse(
      requestId,
      400,
      'INVALID_INPUT',
      'A task cannot be nested under itself',
    );
  }
  if (target.parentId !== parentId) {
    return createErrorResponse(
      requestId,
      400,
      'INVALID_INPUT',
      'nestedUnderId must reference a sibling subtask with the same parentId',
    );
  }
  if (!canHoldNested(target.id, entities)) {
    return createErrorResponse(
      requestId,
      400,
      'INVALID_INPUT',
      'nestedUnderId target cannot hold nested tasks (already nested or exceeding 3 levels)',
    );
  }
  if (taskId && nestedChildrenOf(taskId, entities).length > 0) {
    return createErrorResponse(
      requestId,
      400,
      'INVALID_INPUT',
      'A subtask with nested children cannot be nested',
    );
  }
  return undefined;
};

export interface NestedUnderChangeResult {
  isChange: boolean;
  error?: LocalRestApiResponsePayload;
}

export interface NestedUnderHandlers {
  create(
    requestId: string,
    nestedUnderId: string | null | undefined,
    parentId: string | undefined,
  ): Promise<LocalRestApiResponsePayload | undefined>;
  topLevel(
    requestId: string,
    nestedUnderId: string | null | undefined,
  ): LocalRestApiResponsePayload | undefined;
  change(
    requestId: string,
    nestedUnderId: string | null | undefined,
    task: Task,
  ): Promise<NestedUnderChangeResult>;
}

/**
 * Store-bound wrappers that keep the route handlers compact: they fetch the
 * task entities only when a link is actually set or changed.
 */
export const createNestedUnderHandlers = (store: Store): NestedUnderHandlers => {
  const getEntities = (): Promise<Record<string, Task | undefined>> =>
    firstValueFrom(store.select(selectTaskEntities));
  return {
    create: async (
      requestId,
      nestedUnderId,
      parentId,
    ): Promise<LocalRestApiResponsePayload | undefined> => {
      if (nestedUnderId == null) {
        return undefined;
      }
      const entities = needsEntityLookup(nestedUnderId, parentId)
        ? await getEntities()
        : {};
      return validateNestedUnderId(requestId, nestedUnderId, parentId, entities);
    },
    topLevel: (requestId, nestedUnderId): LocalRestApiResponsePayload | undefined => {
      if (nestedUnderId == null) {
        return undefined;
      }
      const error = validateNestedUnderId(requestId, nestedUnderId, undefined, {});
      if (!nestedUnderId.trim()) {
        return error;
      }
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'nestedUnderId is only allowed on subtasks created with a parentId',
      );
    },
    change: async (requestId, nestedUnderId, task): Promise<NestedUnderChangeResult> => {
      if (!isNestedUnderChange(nestedUnderId, task)) {
        return { isChange: false };
      }
      const entities = needsEntityLookup(nestedUnderId, task.parentId)
        ? await getEntities()
        : {};
      return {
        isChange: true,
        error: validateNestedUnderId(
          requestId,
          nestedUnderId,
          task.parentId,
          entities,
          task.id,
        ),
      };
    },
  };
};

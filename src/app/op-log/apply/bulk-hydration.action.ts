import { createAction, props } from '@ngrx/store';

/**
 * News from other devices are in the store now, or all data was replaced. No reducer and
 * no effect sees single commands; `operations` names the settings that are different.
 */
export const bulkApplyOperations = createAction(
  '[OperationLog] Bulk Apply Operations',
  props<{ operations: { entityType: string; entityId: string }[] }>(),
);

import { Action } from '@ngrx/store';
import { EntityType, OpType } from './operation.types';

export interface PersistentActionMeta {
  /** False: field sync doesn't look at it. */
  isPersistent?: boolean;
  entityType: EntityType;
  entityId?: string;
  entityIds?: string[];
  opType: OpType;
  isRemote?: boolean;
  isBulk?: boolean;
}

export interface PersistentAction extends Action {
  type: string;
  meta: PersistentActionMeta;
  [key: string]: any;
}

export const isPersistentAction = (action: Action): action is PersistentAction =>
  (action as PersistentAction)?.meta?.isPersistent === true;

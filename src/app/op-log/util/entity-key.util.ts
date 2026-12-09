import { toEntityKey as toLibEntityKey } from '@sp/sync-core';
import type { EntityType } from '../core/operation.types';

export const toEntityKey = (entityType: EntityType, entityId: string): string =>
  toLibEntityKey(entityType, entityId);

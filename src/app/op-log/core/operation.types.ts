import type { EntityType as SharedEntityType } from '@sp/shared-schema';

export type EntityType = SharedEntityType;

/** What a command does to the entries it names. */
export enum OpType {
  Create = 'CRT',
  Update = 'UPD',
  Delete = 'DEL',
  Move = 'MOV',
  Batch = 'BATCH',
}

/** What was repaired in a backup, by kind. */
export interface RepairSummary {
  entityStateFixed: number;
  orphanedEntitiesRestored: number;
  invalidReferencesRemoved: number;
  relationshipsFixed: number;
  structureRepaired: number;
  typeErrorsFixed: number;
}

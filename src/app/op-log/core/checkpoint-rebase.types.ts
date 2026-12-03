import type { Operation, VectorClock } from './operation.types';

export interface CheckpointFieldEdit {
  field: string;
  before: unknown;
  after: unknown;
}

/** Device-local evidence. It is never part of an encrypted operation payload. */
export interface CheckpointEditBasis {
  edits: CheckpointFieldEdit[];
  /** null means the adapter explicitly had no entity at this address. */
  beforeEntity: Record<string, unknown> | null;
  afterEntity: Record<string, unknown> | null;
  timeDelta?: { day: string; before: number };
}

export interface CheckpointPendingEdit {
  op: Operation;
  earlierOps?: Operation[];
  checkpointBasis?: CheckpointEditBasis;
  checkpointSent?: true;
}

export interface CheckpointRebaseState {
  sinceSeq: number;
  scope: string;
  pending: CheckpointPendingEdit[];
}

export interface CheckpointReviewItem {
  id: string;
  scope?: string;
  clock?: VectorClock;
  pending: CheckpointPendingEdit;
  reason: 'field' | 'entity' | 'unverified';
  edit?: CheckpointFieldEdit;
  remote?: unknown;
  label?: string;
}

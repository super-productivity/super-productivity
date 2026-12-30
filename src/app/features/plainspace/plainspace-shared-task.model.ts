import { InjectionToken } from '@angular/core';
import type { Task } from '../tasks/task.model';
import type { PlainspaceMember } from '../issue/providers/plainspace/plainspace-api.service';

/** A remote Plainspace task in the shared project list. Only a successful claim imports a local task. */
export interface PlainspaceSharedTask {
  id: string;
  title: string;
  scheduledAt?: string | null;
  isDone: boolean;
  isMine?: boolean;
  /** ID of the retained local task when this preview takes its place in the project. */
  localTaskId?: string;
  /** Absolute link to open the task in the Plainspace web UI. */
  url?: string | null;
  /** Repeats in Plainspace — flagged in the pool so claiming a recurring
   * commitment is visible up front. The cadence stays Plainspace-side. */
  isRecurring: boolean;
  /** Null when unassigned. The legacy claim pool omits this field. */
  assignee?: PlainspaceMember | null;
}

export interface PlainspaceTeamOverview {
  canScheduleTeamTasks?: boolean;
  canEditTeamTasks?: boolean;
  canAssignUnclaimedTasks?: boolean;
  providerId: string;
  tasks: PlainspaceSharedTask[];
  /**
   * `spaceGone`: Plainspace answers "Space not found": deleted, left, or a
   * membership it no longer counts (e.g. terms not re-accepted).
   */
  status: 'ready' | 'loading' | 'unavailable' | 'spaceGone';
  /** Last known remote IDs assigned to the caller, scoped to this provider. */
  assignedTaskIds?: ReadonlySet<string>;
  /** Ownership confirmed by a local write since the last successful snapshot. */
  locallyAssignedTaskIds?: ReadonlySet<string>;
}

export type PlainspaceTeamTaskEdit =
  | { title: string }
  | { taskId: string; changes: { title: string } | { scheduledAt: string | null } };

/** View-only ownership and visibility for native rows inside the shared project. */
export const PLAINSPACE_PROJECT_ROWS = new InjectionToken<{
  ownerLabel(issueId: string, providerId: string): string | undefined;
  hideNativeTask(task: Task): boolean;
}>('PLAINSPACE_PROJECT_ROWS');

import { Task } from '@super-productivity/plugin-api';

export type AutomationTriggerType =
  | 'taskCompleted'
  | 'taskCreated'
  | 'taskUpdated'
  | 'taskStarted'
  | 'taskStopped'
  | 'timeBased'
  | 'shortcut';

export interface AutomationTrigger {
  type: AutomationTriggerType;
  value?: string; // For timeBased: "HH:MM" (24h format)
}

export interface TaskEvent {
  type: AutomationTriggerType;
  task?: Task;
  previousTaskState?: unknown; // only used for "updated"
  changes?: Record<string, unknown>;
  runId?: string; // only for "timeBased": the same on every device that runs the rule
}

// The root Prettier (pre-commit hook) and this workspace's newer one (lint) wrap this union
// differently, so either would undo the other.
// prettier-ignore
export type ConditionType =
  | 'titleContains'
  | 'titleStartsWith'
  | 'projectIs'
  | 'hasTag'
  | 'weekdayIs'
  | 'priorityIs';

export interface Condition {
  type: ConditionType;
  value: string;
  isRegex?: boolean;
}

export type ActionType =
  | 'createTask'
  | 'deleteTask'
  | 'addTag'
  | 'removeTag'
  | 'moveToProject'
  | 'setPriority'
  | 'displaySnack'
  | 'displayDialog'
  | 'webhook';

export interface Action {
  type: ActionType;
  value: string; // For createTask: title; For addTag/moveToProject: tag/project identifier; For setPriority: high/medium/low/none; For deleteTask: unused
}

export interface AutomationRule {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  conditions: Condition[];
  actions: Action[];
  isEnabled: boolean;
}

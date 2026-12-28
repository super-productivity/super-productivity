import { Task } from '../../tasks/task.model';
import { FieldMapping, FieldMappingContext } from './issue-sync.model';

/** Issue field → the value the user's own edit wants there; `undefined` clears it. */
export type DirectEdits = Readonly<Record<string, unknown>>;

const PLAN_FIELDS: ReadonlySet<keyof Task> = new Set<keyof Task>([
  'dueDay',
  'dueWithTime',
]);

/**
 * Whether `mapping` speaks for its issue field. A date is a day or a time on the
 * task but one value on the issue: the empty one of the two must not count, or a
 * day-only plan would read as "no time" and erase the date (#10099).
 */
export const isDecidingMapping = (
  task: Task,
  mapping: FieldMapping,
  mappings: readonly FieldMapping[],
): boolean => {
  if (!mapping.isDirectEditPush) {
    return true;
  }
  const group = mappings.filter(
    (m) => m.isDirectEditPush && m.issueField === mapping.issueField,
  );
  return mapping === (group.find((m) => task[m.taskField] != null) ?? group[0]);
};

const getDecidingMappings = (
  task: Task,
  mappings: readonly FieldMapping[],
): FieldMapping[] =>
  mappings.filter((m) => m.isDirectEditPush && isDecidingMapping(task, m, mappings));

/**
 * The edits in `changes` that `mappings` push for direct edits only. A repeating
 * task gets its planned date from its repeat settings, so that one is left out.
 */
export const getDirectEdits = (
  task: Task,
  changes: Partial<Task>,
  mappings: readonly FieldMapping[],
  ctx: FieldMappingContext,
): DirectEdits => {
  const editedIssueFields = new Set(
    mappings
      .filter((m) => m.taskField in changes)
      .filter((m) => !(task.repeatCfgId && PLAN_FIELDS.has(m.taskField)))
      .map((m) => m.issueField),
  );
  return Object.fromEntries(
    getDecidingMappings(task, mappings)
      .filter((m) => editedIssueFields.has(m.issueField))
      .map((m) => [m.issueField, m.toIssueValue(task[m.taskField], ctx)]),
  );
};

/**
 * `edits` as task field changes, for `computePushDecisions`. An edit the task has
 * moved on from (edited again, pulled, moved in the Planner) is dropped.
 */
export const getDirectEditChanges = (
  task: Task,
  edits: DirectEdits,
  mappings: readonly FieldMapping[],
  ctx: FieldMappingContext,
): Partial<Task> =>
  Object.fromEntries(
    getDecidingMappings(task, mappings)
      .filter(
        (m) =>
          m.issueField in edits &&
          m.toIssueValue(task[m.taskField], ctx) === edits[m.issueField],
      )
      .map((m) => [m.taskField, task[m.taskField]]),
  );

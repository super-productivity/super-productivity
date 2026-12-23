import {
  BatchOperation,
  BatchTaskCreate,
  BatchTaskDelete,
  BatchTaskReorder,
  BatchTaskUpdate,
  Task,
} from '@super-productivity/plugin-api';
import { ParsedTask, trimBlankLines } from './markdown-parser';
import { findParentRows, matchRowsToTasks } from './match-rows';

interface ValidationResult {
  isValid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Validate that operations are safe to execute
 * Catches invalid parent references and missing task IDs
 */
const validateOperations = (
  operations: BatchOperation[],
  spTasks: Task[],
): ValidationResult => {
  const errors: string[] = [];
  const warnings: string[] = [];

  const spTaskIds = new Set(spTasks.map((t) => t.id));
  const tempIds = new Set<string>();

  operations.forEach((op, index) => {
    switch (op.type) {
      case 'create':
        tempIds.add(op.tempId);
        if (op.data.parentId) {
          const parentExists =
            spTaskIds.has(op.data.parentId) || tempIds.has(op.data.parentId);
          if (!parentExists) {
            warnings.push(
              `Operation ${index}: Create task "${op.data.title}" references ` +
                `non-existent parent "${op.data.parentId}"`,
            );
          }
        }
        break;

      case 'update':
        if (!spTaskIds.has(op.taskId) && !tempIds.has(op.taskId)) {
          errors.push(
            `Operation ${index}: Update references non-existent task "${op.taskId}"`,
          );
        }
        if (op.updates.parentId !== undefined && op.updates.parentId !== null) {
          const parentExists =
            spTaskIds.has(op.updates.parentId) || tempIds.has(op.updates.parentId);
          if (!parentExists) {
            warnings.push(
              `Operation ${index}: Update task "${op.taskId}" to non-existent parent "${op.updates.parentId}"`,
            );
          }
        }
        break;

      case 'delete':
        if (!spTaskIds.has(op.taskId)) {
          warnings.push(
            `Operation ${index}: Delete references non-existent task "${op.taskId}"`,
          );
        }
        break;
    }
  });

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
  };
};

/** Build the updates that bring a task in line with its row. */
const getTaskUpdates = (
  row: ParsedTask,
  spTask: Task,
  parentId: string | null,
): BatchTaskUpdate['updates'] => {
  const updates: BatchTaskUpdate['updates'] = {};
  if (spTask.title !== row.title) {
    updates.title = row.title;
  }
  if (spTask.isDone !== row.completed) {
    updates.isDone = row.completed;
  }
  // Blank lines around the notes can't be told apart from those between tasks
  if (
    !row.preserveNotes &&
    trimBlankLines(spTask.notes || '') !== trimBlankLines(row.notes || '')
  ) {
    updates.notes = row.notes || '';
  }
  if ((spTask.parentId || null) !== parentId) {
    updates.parentId = parentId;
  }
  return updates;
};

const createTask = (row: ParsedTask, parentId: string | null): BatchTaskCreate => ({
  type: 'create',
  tempId: `temp_${row.line}`,
  data: {
    title: row.title,
    isDone: row.completed,
    notes: row.notes,
    ...(parentId ? { parentId } : {}),
  },
});

/** An unparsed row keeps its task as it is in the app, only in the row's place. */
export const addKeptRows = (
  parsedTasks: ParsedTask[],
  unparsedRows: ParsedTask[],
  spTasks: Task[],
): ParsedTask[] => {
  const spById = new Map(spTasks.map((task) => [task.id, task]));
  const keptRows = unparsedRows.flatMap((row) => {
    const spTask = row.id ? spById.get(row.id) : undefined;
    return spTask
      ? [{ ...row, title: spTask.title, completed: spTask.isDone, notes: spTask.notes }]
      : [];
  });
  return keptRows.length
    ? [...parsedTasks, ...keptRows].sort((a, b) => a.line - b.line)
    : parsedTasks;
};

/**
 * Generate batch operations to sync markdown tasks to Super Productivity.
 * Send them with `runOperations`: some need more than one batch.
 */
export const generateTaskOperations = (
  parsedTasks: ParsedTask[],
  spTasks: Task[],
  projectId: string,
  unparsedRows: ParsedTask[] = [],
): BatchOperation[] => {
  const mdTasks = addKeptRows(parsedTasks, unparsedRows, spTasks);
  const parentRows = findParentRows(mdTasks);
  const matches = matchRowsToTasks(mdTasks, parentRows, spTasks);
  const getId = (row: ParsedTask): string => matches.get(row)?.id ?? `temp_${row.line}`;

  const creates: BatchTaskCreate[] = [];
  const updates: BatchTaskUpdate[] = [];
  const updatesById = new Map<string, BatchTaskUpdate['updates']>();
  const addUpdates = (taskId: string, changes: BatchTaskUpdate['updates']): void => {
    const existing = updatesById.get(taskId);
    if (existing) {
      Object.assign(existing, changes);
    } else if (Object.keys(changes).length > 0) {
      updatesById.set(taskId, changes);
      updates.push({ type: 'update', taskId, updates: changes });
    }
  };

  // First pass: create and update tasks
  const subtaskRows = new Map<ParsedTask, ParsedTask[]>();
  mdTasks.forEach((row) => {
    const parentRow = parentRows.get(row);
    if (parentRow) {
      subtaskRows.set(parentRow, [...(subtaskRows.get(parentRow) ?? []), row]);
    }
    const parentId = parentRow ? getId(parentRow) : null;
    const spTask = matches.get(row);
    if (spTask) {
      addUpdates(spTask.id, getTaskUpdates(row, spTask, parentId));
    } else {
      creates.push(createTask(row, parentId));
    }
  });

  // Second pass: set each task's subtasks in the order of the file
  const spTaskIds = new Set(spTasks.map((task) => task.id));
  mdTasks.forEach((row) => {
    const rows = subtaskRows.get(row) ?? [];
    const spTask = matches.get(row);
    const current = spTask?.subTaskIds ?? [];
    // Backlog subtasks without a row aren't in `spTasks`; the app would make those
    // missing from the list top-level tasks
    const subTaskIds = [
      ...rows.map(getId),
      ...current.filter((id) => !spTaskIds.has(id)),
    ];
    // The app lists the new subtasks of a new parent itself, but not moved ones
    const isChanged = spTask
      ? current.length !== subTaskIds.length ||
        current.some((id, index) => id !== subTaskIds[index])
      : rows.some((subtaskRow) => matches.has(subtaskRow));
    if (isChanged) {
      addUpdates(getId(row), { subTaskIds });
    }
  });

  // Third pass: delete tasks that exist in SP but not in MD
  const keptIds = new Set([...matches.values()].map((task) => task.id));
  const deletes = spTasks
    .filter((spTask) => !keptIds.has(spTask.id) && spTask.projectId === projectId)
    .map((spTask): BatchTaskDelete => ({ type: 'delete', taskId: spTask.id }));

  // The reorder comes last so that newly created tasks are ordered correctly
  const rootIds = mdTasks.filter((row) => !parentRows.has(row)).map(getId);
  const reorder: BatchTaskReorder[] = rootIds.length
    ? [{ type: 'reorder', taskIds: rootIds }]
    : [];
  // The app splits large batches, and a new or moved subtask adds itself to its
  // parent's list: after the update that sets the list, it would be in it twice.
  const moves = updates.filter((op) => op.updates.parentId);
  const otherUpdates = updates.filter((op) => !op.updates.parentId);
  const allOperations = [...creates, ...moves, ...otherUpdates, ...deletes, ...reorder];

  const validation = validateOperations(allOperations, spTasks);
  if (!validation.isValid) {
    console.error('[sync-md] Invalid operations generated:', validation.errors);
  }
  if (validation.warnings.length > 0) {
    console.warn('[sync-md] Operation warnings:', validation.warnings);
  }
  return allOperations;
};

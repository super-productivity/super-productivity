import type { TaskRepeatCfgCopy } from '../task-repeat-cfg.model';

/**
 * "If you fall behind" in the repeat dialog: one choice for what used to be two
 * checkboxes whose combination was invisible. The extra removal flag is opt-in.
 */
export type FallBehindChoice = 'KEEP' | 'LATEST' | 'REMOVE' | 'WAIT';

type FallBehindFields = Pick<
  TaskRepeatCfgCopy,
  'waitForCompletion' | 'skipOverdue' | 'removeOverdueCopies'
>;

/**
 * Waiting is checked first when copies are created, so it decides what the
 * user sees. A legacy config with both flags shows as "Wait" and keeps both
 * until the user picks a choice.
 */
export const toFallBehindChoice = (cfg: FallBehindFields): FallBehindChoice => {
  if (cfg.waitForCompletion) {
    return 'WAIT';
  }
  if (!cfg.skipOverdue) {
    return 'KEEP';
  }
  return cfg.removeOverdueCopies ? 'REMOVE' : 'LATEST';
};

/**
 * "Wait" deliberately turns skipping off: waiting then means nothing silently
 * disappears and at most one copy is open. Dropping missed dates is "Only keep
 * the latest".
 */
export const fromFallBehindChoice = (
  choice: FallBehindChoice,
): Required<FallBehindFields> => {
  switch (choice) {
    case 'REMOVE':
      return { waitForCompletion: false, skipOverdue: true, removeOverdueCopies: true };
    case 'LATEST':
      return { waitForCompletion: false, skipOverdue: true, removeOverdueCopies: false };
    case 'WAIT':
      return { waitForCompletion: true, skipOverdue: false, removeOverdueCopies: false };
    case 'KEEP':
    default:
      return { waitForCompletion: false, skipOverdue: false, removeOverdueCopies: false };
  }
};

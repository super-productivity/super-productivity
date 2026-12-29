import type { PluginFieldMapping } from '@super-productivity/plugin-api';

type TaskField = PluginFieldMapping['taskField'];
type ToTaskValue = PluginFieldMapping['toTaskValue'];

const pullOnly = (
  taskField: TaskField,
  issueField: string,
  toTaskValue: ToTaskValue = (value) => value,
): PluginFieldMapping => ({
  taskField,
  issueField,
  defaultDirection: 'pullOnly',
  isPullOnly: true,
  toIssueValue: (value) => value,
  toTaskValue,
});

/** `isLinked` tells whether the app already has a task for this line. */
export const createFieldMappings = (
  isLinked: (id: string) => boolean,
): PluginFieldMapping[] => {
  // A day that is taken out of the note goes from the task as well. A new task without one
  // gets what the app has for it: today, if the user adds it by hand.
  const toDay: ToTaskValue = (day, { issueId }) =>
    day ?? (isLinked(issueId) ? null : undefined);
  return [
    {
      taskField: 'isDone',
      issueField: 'completed',
      defaultDirection: 'both',
      toIssueValue: (isDone) => !!isDone,
      toTaskValue: (completed) => !!completed,
    },
    pullOnly('title', 'title'),
    pullOnly('tagIds', 'labels'),
    // A date of the note is a day. If it changes, a time of day in the app is outdated.
    pullOnly('dueWithTime', 'scheduled', () => null),
    pullOnly('dueDay', 'scheduled', toDay),
    pullOnly('deadlineWithTime', 'due', () => null),
    pullOnly('deadlineDay', 'due', toDay),
  ];
};

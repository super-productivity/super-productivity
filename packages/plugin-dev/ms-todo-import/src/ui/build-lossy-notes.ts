import { MsTodoImportModel, MsTodoTask } from '../parse/normalized-model';
import { buildProjectTitles } from '../map/plan-import';

export interface LossNote {
  key: string;
  params?: Record<string, string | number>;
  /** one line per affected list or task, so each can be found after the import */
  details?: LossNote[];
}

export const buildLossyNotes = (
  model: MsTodoImportModel,
  selected: ReadonlySet<string>,
): LossNote[] => {
  const projects = model.projects.filter((project) => selected.has(project.extId));
  const tasks = model.tasks.filter((task) => selected.has(task.projectExtId));
  // the project titles the import creates, so the lines match the menu
  const listTitles = buildProjectTitles(model);
  const taskTitles = new Map(model.tasks.map((task) => [task.extId, task.title]));
  const taskLine = (task: MsTodoTask): LossNote => {
    const list = listTitles.get(task.projectExtId) ?? '';
    // a step is named with its task
    return task.parentExtId
      ? {
          key: 'LOSS.DETAIL_STEP',
          params: {
            list,
            task: taskTitles.get(task.parentExtId) ?? '',
            step: task.title,
          },
        }
      : { key: 'LOSS.DETAIL_TASK', params: { list, task: task.title } };
  };
  const notes: LossNote[] = [];
  const addCount = (key: string, count: number, details: LossNote[]): void => {
    if (count) {
      notes.push({ key, params: { count }, details });
    }
  };

  const unmappedRepeats = tasks.filter((task) => task.isRecurring && !task.repeat);
  addCount('LOSS.RECURRING', unmappedRepeats.length, unmappedRepeats.map(taskLine));
  const lostReminders = tasks.filter((task) => task.hasReminder && !task.remindAt);
  addCount('LOSS.REMINDERS', lostReminders.length, lostReminders.map(taskLine));
  const withAttachments = tasks.filter((task) => task.hasAttachments);
  addCount(
    'LOSS.ATTACHMENTS',
    withAttachments.length,
    withAttachments.map((task) =>
      task.attachmentNames?.length
        ? {
            key: 'LOSS.DETAIL_ATTACHMENTS',
            params: { ...taskLine(task).params, files: task.attachmentNames.join(', ') },
          }
        : taskLine(task),
    ),
  );
  const truncatedProjects = projects.filter((project) => project.truncatedFieldCount);
  const truncatedTasks = tasks.filter((task) => task.truncatedFieldCount);
  addCount(
    'LOSS.TRUNCATED_FIELDS',
    [...truncatedProjects, ...truncatedTasks].reduce(
      (count, item) => count + (item.truncatedFieldCount || 0),
      0,
    ),
    [
      ...truncatedProjects.map((project) => ({
        key: 'LOSS.DETAIL_LIST',
        params: { list: listTitles.get(project.extId) ?? '' },
      })),
      ...truncatedTasks.map(taskLine),
    ],
  );
  notes.push({
    key: model.isIncludeCompleted ? 'LOSS.ALWAYS_WITH_COMPLETED' : 'LOSS.ALWAYS',
  });
  return notes;
};

import { mdToSp } from '../sync/md-to-sp';
import { toTaskStates } from '../sync/last-sync';

/** Import a file when only the file changed: a task without a row was deleted there. */
export const importContent = async (
  content: string,
  projectId: string,
): Promise<void> => {
  const tasks = toTaskStates(await PluginAPI.getTasks());
  await mdToSp(content, projectId, { filePath: '', projectId, content: '', tasks });
};

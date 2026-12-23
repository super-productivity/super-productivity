import { writeTasksFile } from '../helper/file-utils';
import { LocalUserCfg } from '../local-config';
import { loadProject } from './load-project';
import { updateMarkdown } from './update-markdown';

/**
 * Bring the note in line with the tasks of the project.
 * @param content what the note contains
 * @returns what it contains now, or null if it was changed in another program meanwhile
 */
export const spToMd = async (
  { filePath, projectId }: LocalUserCfg,
  content: string,
): Promise<string | null> => {
  const { tasks } = await loadProject(projectId);
  const newContent = updateMarkdown(content, tasks);
  if (newContent === content) {
    return content;
  }
  const isWritten = await writeTasksFile(filePath, newContent, content);
  return isWritten ? newContent : null;
};

import typia, { tags } from 'typia';
import {
  DialogCfg,
  Hooks,
  NotifyCfg,
  PluginCreateTaskData,
  PluginUpdateTaskOptions,
  PluginHeaderBtnCfg,
  PluginNodeScriptRequest,
} from './plugin-api.model';
import {
  BatchUpdateRequest,
  ProjectFolderMove,
  SnackCfg,
  PluginSectionContext,
  PluginCreateSection,
  PluginSectionUpdate,
  PluginSectionTaskMove,
} from '@super-productivity/plugin-api';
import { TaskCopy } from '../features/tasks/task.model';
import { ProjectCopy } from '../features/project/project.model';
import { TagCopy } from '../features/tag/tag.model';

/**
 * The ID ends up in sync operations, whose IDs the server caps at 255 characters,
 * and in calendar file names. Loosening the rule later is safe, tightening is not.
 */
interface CreateTaskData extends PluginCreateTaskData {
  id?: string & tags.MaxLength<100> & tags.Pattern<'^[A-Za-z0-9_-]+$'>;
}

/**
 * Input validators for PluginBridgeService. typia inlines a full validator at
 * every `typia.assert<T>()` call site, and some (e.g. Partial<ProjectCopy>) are
 * large, so each type gets one shared instance instead of a copy per call site.
 */
export const pluginAssert = {
  string: typia.createAssert<string>(),
  nullableString: typia.createAssert<string | null>(),
  sectionContext: typia.createAssert<PluginSectionContext>(),
  createSection: typia.createAssert<PluginCreateSection>(),
  sectionUpdate: typia.createAssert<PluginSectionUpdate>(),
  sectionTaskMove: typia.createAssert<PluginSectionTaskMove>(),
  number: typia.createAssert<number>(),
  stringArray: typia.createAssert<string[]>(),
  contextType: typia.createAssert<'project' | 'task'>(),
  snackCfg: typia.createAssert<SnackCfg>(),
  notifyCfg: typia.createAssert<NotifyCfg>(),
  dialogCfg: typia.createAssert<DialogCfg>(),
  partialTask: typia.createAssert<Partial<TaskCopy>>(),
  createTaskData: typia.createAssert<CreateTaskData>(),
  updateTaskOptions: typia.createAssert<PluginUpdateTaskOptions | undefined>(),
  partialProject: typia.createAssert<Partial<ProjectCopy>>(),
  projectFolderMoves: typia.createAssert<ProjectFolderMove[]>(),
  partialTag: typia.createAssert<Partial<TagCopy>>(),
  batchUpdateRequest: typia.createAssert<BatchUpdateRequest>(),
  hook: typia.createAssert<Hooks>(),
  headerBtnCfg: typia.createAssert<Omit<PluginHeaderBtnCfg, 'pluginId'>>(),
  nodeScriptRequest: typia.createAssert<PluginNodeScriptRequest>(),
};

import {
  PluginAppState,
  PluginNote,
  PluginSimpleCounterFull,
} from '@super-productivity/plugin-api';
import { GlobalConfigState } from '../../features/config/global-config.model';
import { MenuTreeState } from '../../features/menu-tree/store/menu-tree.model';
import { NoteState } from '../../features/note/note.model';
import { ProjectCopy, ProjectState } from '../../features/project/project.model';
import { SimpleCounter } from '../../features/simple-counter/simple-counter.model';
import { TagCopy, TagState } from '../../features/tag/tag.model';
import { TaskRepeatCfgState } from '../../features/task-repeat-cfg/task-repeat-cfg.model';
import { Task, TaskState } from '../../features/tasks/task.model';
import { toPluginMenuTree } from './to-plugin-menu-tree.util';
import { toPluginTaskRepeatCfgs } from './to-plugin-task-repeat-cfgs.util';

export interface PluginAppStateSources {
  taskState: TaskState | undefined;
  projectState: ProjectState | undefined;
  tagState: TagState | undefined;
  noteState: NoteState | undefined;
  taskRepeatCfgState: TaskRepeatCfgState | undefined;
  allSimpleCounters: SimpleCounter[] | undefined;
  globalConfig: GlobalConfigState | undefined;
  menuTreeState: MenuTreeState | undefined;
  todayStr: string;
}

/**
 * Builds the read-only `PluginAppState` snapshot exposed by `PluginAPI.getAppState()`,
 * stripping credential surfaces (`globalConfig.sync`, `globalConfig.misc.unsplashApiKey`,
 * and per-project `issueIntegrationCfgs`) and deep-cloning `menuTree`.
 */
export const toPluginAppState = ({
  taskState,
  projectState,
  tagState,
  noteState,
  taskRepeatCfgState,
  allSimpleCounters,
  globalConfig,
  menuTreeState,
  todayStr,
}: PluginAppStateSources): PluginAppState => {
  const simpleCounters: Record<string, PluginSimpleCounterFull> = {};
  (allSimpleCounters ?? []).forEach((counter) => {
    simpleCounters[counter.id] = {
      id: counter.id,
      title: counter.title,
      type: String(counter.type),
      isEnabled: counter.isEnabled,
      isOn: (counter as { isOn?: boolean }).isOn,
      countOnDay: counter.countOnDay ?? {},
    };
  });

  const projects: Record<string, ProjectCopy> = {};
  const rawProjects = (projectState?.entities ?? {}) as Record<
    string,
    ProjectCopy | undefined
  >;
  for (const id of Object.keys(rawProjects)) {
    const p = rawProjects[id];
    if (!p) continue;
    const safe = { ...p };
    delete (safe as { issueIntegrationCfgs?: unknown }).issueIntegrationCfgs;
    projects[id] = safe as ProjectCopy;
  }

  const safeGlobalConfig: Record<string, unknown> = { ...(globalConfig ?? {}) };
  delete safeGlobalConfig['sync'];
  if (safeGlobalConfig['misc']) {
    const safeMisc = { ...(safeGlobalConfig['misc'] as Record<string, unknown>) };
    delete safeMisc['unsplashApiKey'];
    safeGlobalConfig['misc'] = safeMisc;
  }

  return {
    tasks: (taskState?.entities ?? {}) as Record<string, Task>,
    projects,
    tags: (tagState?.entities ?? {}) as Record<string, TagCopy>,
    notes: (noteState?.entities ?? {}) as Record<string, PluginNote>,
    taskRepeatCfgs: toPluginTaskRepeatCfgs(taskRepeatCfgState?.entities, todayStr),
    simpleCounters,
    globalConfig: safeGlobalConfig,
    menuTree: toPluginMenuTree(menuTreeState),
  };
};

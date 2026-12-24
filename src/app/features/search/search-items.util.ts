import { INBOX_PROJECT } from '../project/project.const';
import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';
import { DEFAULT_TASK, Task } from '../tasks/task.model';
import { Note } from '../note/note.model';
import { DEFAULT_TAG, TODAY_TAG } from '../tag/tag.const';
import { resolveDisplayTagIds } from '../tasks/util/resolve-display-tag-ids.util';
import {
  getRestoreTaskPayload,
  RecentlyDeletedEntry,
} from '../tasks/recently-deleted/recently-deleted.util';
import { TaskRepeatCfg } from '../task-repeat-cfg/task-repeat-cfg.model';
import { isRepeatCfgPaused } from '../task-repeat-cfg/is-repeat-cfg-paused.util';
import { getNextCreatedOccurrence } from '../task-repeat-cfg/store/get-next-created-occurrence.util';
import { dateStrToUtcDate } from '../../util/date-str-to-utc-date';
import { getDbDateStr } from '../../util/get-db-date-str';
import { Log } from '../../core/log';
import { normalizeSearchText, stripMarkdownLineMarks } from './search-match.util';
import { SearchItem } from './search.model';
import { getNestTarget } from '../../util/nested-task';

/**
 * Maps app data to `SearchItem`s. Pure: the panel combines the streams, these
 * only shape the rows. The folder maps give a context's folder path
 * (`Folder › Subfolder`), shown before its title.
 */

const FALLBACK_CTX = { ...DEFAULT_TAG, icon: 'help_outline', color: 'black' } as Tag;

export const getContextColor = (ctx: Tag | Project): string =>
  (ctx as Tag).color || ctx.theme?.primary || '';

const withFolder = (title: string, folderPath: string | undefined): string =>
  folderPath ? `${folderPath} › ${title}` : title;

/** The text a task matches on beyond its title: notes and link URLs. */
const getTaskBody = (task: Task): string =>
  [
    task.notes || '',
    ...(task.attachments || [])
      .filter((attachment) => attachment.type === 'LINK')
      .map((attachment) => attachment.path || ''),
  ].join('\n');

interface NormalizedTaskText {
  normTitle: string;
  normBody: string;
}

/**
 * Store tasks are immutable, so a task object's normalized text never goes
 * stale. While a task is tracked, `allTasks$` emits every second; only the
 * tracked task is a new object then, so only its text is normalized again.
 */
const normalizedTaskTextCache = new WeakMap<Task, NormalizedTaskText>();

const getNormalizedTaskText = (task: Task): NormalizedTaskText => {
  let text = normalizedTaskTextCache.get(task);
  if (!text) {
    text = {
      normTitle: normalizeSearchText(task.title),
      normBody: normalizeSearchText(getTaskBody(task)),
    };
    normalizedTaskTextCache.set(task, text);
  }
  return text;
};

export const mapTasksToSearchItems = (
  isArchiveTask: boolean,
  tasks: Task[],
  projects: Project[],
  tags: Tag[],
  projectFolderMap: Map<string, string>,
  tagFolderMap: Map<string, string>,
): SearchItem[] => {
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const tagMap = new Map(tags.map((t) => [t.id, t]));
  // A sub-subtask names its middle task as parent, as task lists do. Tags and
  // navigation keep the stored parent. Archived links aren't honored.
  let entities: Record<string, Task> | undefined;
  const getDisplayParentTitle = (task: Task, parent?: Task): string | null => {
    if (!isArchiveTask && task.nestedUnderId) {
      entities ??= Object.fromEntries(taskMap);
      const middleId = getNestTarget(task, entities);
      if (middleId) {
        return taskMap.get(middleId)?.title ?? null;
      }
    }
    return parent?.title ?? null;
  };

  return tasks.map((task) => {
    const parent = task.parentId ? taskMap.get(task.parentId) : undefined;
    const tagId = resolveDisplayTagIds(task, parent)[0];
    let ctx: Tag | Project | undefined = task.projectId
      ? projectMap.get(task.projectId)
      : tagMap.get(tagId);
    let contextPath: string;
    if (!ctx) {
      Log.err(`Could not find context for task: ${task.id}`);
      ctx = FALLBACK_CTX;
      contextPath = ctx.title;
    } else if (task.projectId) {
      contextPath = withFolder(ctx.title, projectFolderMap.get(task.projectId));
    } else {
      contextPath =
        tagId && tagId !== TODAY_TAG.id
          ? withFolder(ctx.title, tagFolderMap.get(tagId))
          : ctx.title;
    }
    return {
      id: task.id,
      title: task.title,
      ...getNormalizedTaskText(task),
      body: task.notes || '',
      projectId: task.projectId || null,
      parentId: task.parentId || null,
      parentTitle: getDisplayParentTitle(task, parent),
      tagId,
      scopeTagIds: [...(task.tagIds || []), ...(parent?.tagIds || [])],
      isArchiveTask,
      isDone: !!task.isDone,
      sortTime: (task.isDone && task.doneOn) || task.modified || task.created || 0,
      dueDay: task.dueDay || null,
      dueWithTime: task.dueWithTime || null,
      doneOn: task.doneOn || null,
      issueType: task.issueType || null,
      ctx,
      contextPath,
      color: getContextColor(ctx),
    };
  });
};

/**
 * Recently deleted tasks are searchable, because searching for its title is
 * how people look for a task that went missing. Each is shown where restoring
 * puts it; a deleted subtask comes back top-level, so it is listed without its
 * old parent. A match on a subtask title finds its deleted parent.
 */
export const mapDeletedEntriesToSearchItems = (
  entries: RecentlyDeletedEntry[],
  liveTaskIds: ReadonlySet<string>,
  projects: Project[],
  tags: Tag[],
  projectFolderMap: Map<string, string>,
  tagFolderMap: Map<string, string>,
): SearchItem[] => {
  const shown = entries.filter((entry) => !liveTaskIds.has(entry.id));
  const projectIds = new Set(projects.map((p) => p.id));
  const items = mapTasksToSearchItems(
    false,
    shown.map((entry) => getRestoreTaskPayload(entry, (id) => projectIds.has(id)).task),
    projects,
    tags,
    projectFolderMap,
    tagFolderMap,
  );
  return items.map((item, i) => {
    const deletedEntry = shown[i];
    const subTaskTitles = deletedEntry.subTasks.map((t) => t.title).join('\n');
    return {
      ...item,
      normBody: `${item.normBody}\n${normalizeSearchText(subTaskTitles)}`,
      isDone: false,
      sortTime: deletedEntry.deletedAt,
      deletedEntry,
    };
  });
};

const getNextCopyDay = (cfg: TaskRepeatCfg, todayStr: string): string | null => {
  if (isRepeatCfgPaused(cfg, todayStr)) {
    return null;
  }
  try {
    const next = getNextCreatedOccurrence(cfg, dateStrToUtcDate(todayStr));
    return next ? getDbDateStr(next) : null;
  } catch (e) {
    // One broken series must not empty the whole search.
    Log.warn('Failed to compute next repeat occurrence', e);
    return null;
  }
};

/**
 * Recurring tasks without an open copy, which search would otherwise only find
 * as an old, finished one. With an open copy, that copy is the result.
 */
export const mapRepeatCfgsToSearchItems = (
  repeatCfgs: TaskRepeatCfg[],
  repeatCfgIdsWithOpenCopy: readonly string[],
  todayStr: string,
  getRepeatRule: (cfg: TaskRepeatCfg) => string,
  projects: Project[],
  tags: Tag[],
  projectFolderMap: Map<string, string>,
  tagFolderMap: Map<string, string>,
): SearchItem[] => {
  const openIds = new Set(repeatCfgIdsWithOpenCopy);
  const shown = repeatCfgs.filter((cfg) => !openIds.has(cfg.id));
  const items = mapTasksToSearchItems(
    false,
    shown.map(
      (cfg): Task => ({
        ...DEFAULT_TASK,
        id: cfg.id,
        title: cfg.title || '',
        notes: cfg.notes,
        // A series without a project or tag adds its copies to the Inbox.
        projectId: cfg.projectId || (cfg.tagIds.length ? '' : INBOX_PROJECT.id),
        tagIds: cfg.tagIds,
        created: cfg.lastTaskCreation ?? 0,
      }),
    ),
    projects,
    tags,
    projectFolderMap,
    tagFolderMap,
  );
  return items.map((item, i) => ({
    ...item,
    dueDay: getNextCopyDay(shown[i], todayStr),
    repeatCfg: shown[i],
    repeatRule: getRepeatRule(shown[i]),
  }));
};

export const mapNotesToSearchItems = (
  notes: Note[],
  projects: Project[],
  projectFolderMap: Map<string, string>,
): SearchItem[] => {
  const projectMap = new Map(projects.map((p) => [p.id, p]));

  return notes.map((note) => {
    const content = note.content || '';
    const title = stripMarkdownLineMarks(content.split('\n')[0]).trim() || 'Note';
    const project = note.projectId ? projectMap.get(note.projectId) : undefined;
    const ctx: Tag | Project = note.projectId ? project || FALLBACK_CTX : TODAY_TAG;
    return {
      id: note.id,
      title,
      normTitle: normalizeSearchText(title),
      normBody: normalizeSearchText(content),
      body: content,
      projectId: note.projectId || null,
      parentId: null,
      parentTitle: null,
      tagId: note.projectId ? '' : TODAY_TAG.id,
      scopeTagIds: [],
      isArchiveTask: false,
      isDone: false,
      sortTime: note.modified || note.created || 0,
      dueDay: null,
      dueWithTime: null,
      doneOn: null,
      issueType: null,
      ctx,
      contextPath:
        project && note.projectId
          ? withFolder(project.title, projectFolderMap.get(note.projectId))
          : ctx.title,
      color: getContextColor(ctx),
      isNote: true,
    };
  });
};

const mapContextToSearchItem = (
  ctx: Tag | Project,
  folderPath: string | undefined,
  type: 'PROJECT' | 'TAG',
): SearchItem => ({
  id: ctx.id,
  title: ctx.title,
  normTitle: normalizeSearchText(ctx.title),
  normBody: '',
  body: '',
  projectId: type === 'PROJECT' ? ctx.id : null,
  parentId: null,
  parentTitle: null,
  tagId: type === 'TAG' ? ctx.id : '',
  scopeTagIds: [],
  isArchiveTask: false,
  isDone: false,
  sortTime: 0,
  dueDay: null,
  dueWithTime: null,
  doneOn: null,
  issueType: null,
  ctx,
  contextPath: folderPath || '',
  color: getContextColor(ctx),
  isProject: type === 'PROJECT',
  isTag: type === 'TAG',
});

/** Projects themselves are results, so one can be opened by name (#10223). */
export const mapProjectsToSearchItems = (
  projects: Project[],
  projectFolderMap: Map<string, string>,
): SearchItem[] =>
  projects.map((p) => mapContextToSearchItem(p, projectFolderMap.get(p.id), 'PROJECT'));

export const mapTagsToSearchItems = (
  tags: Tag[],
  tagFolderMap: Map<string, string>,
): SearchItem[] =>
  tags.map((t) => mapContextToSearchItem(t, tagFolderMap.get(t.id), 'TAG'));

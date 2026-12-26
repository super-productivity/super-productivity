import { Task } from '../tasks/task.model';
import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';
import { Note } from '../note/note.model';
import { TODAY_TAG } from '../tag/tag.const';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../task-repeat-cfg/task-repeat-cfg.model';
import { RecentlyDeletedEntry } from '../tasks/recently-deleted/recently-deleted.util';
import {
  mapDeletedEntriesToSearchItems,
  mapNotesToSearchItems,
  mapProjectsToSearchItems,
  mapRepeatCfgsToSearchItems,
  mapTagsToSearchItems,
  mapTasksToSearchItems,
} from './search-items.util';

const createTask = (overrides: Partial<Task> = {}): Task =>
  ({
    id: 'task-1',
    title: 'Test Task',
    notes: '',
    parentId: null,
    projectId: null,
    tagIds: ['tag-1'],
    issueType: null,
    timeSpentOnDay: {},
    created: 1000,
    subTaskIds: [],
    isDone: false,
    ...overrides,
  }) as Task;

const createProject = (overrides: Partial<Project> = {}): Project =>
  ({
    id: 'proj-1',
    title: 'Test Project',
    icon: 'list',
    theme: { primary: '#123456' },
    ...overrides,
  }) as Project;

const createTag = (overrides: Partial<Tag> = {}): Tag =>
  ({
    id: 'tag-1',
    title: 'Test Tag',
    icon: 'label',
    color: '#abcdef',
    ...overrides,
  }) as Tag;

const NO_FOLDERS = new Map<string, string>();

const mapTasks = (
  tasks: Task[],
  {
    isArchive = false,
    projects = [createProject()],
    tags = [createTag()],
    projectFolderMap = NO_FOLDERS,
    tagFolderMap = NO_FOLDERS,
  }: {
    isArchive?: boolean;
    projects?: Project[];
    tags?: Tag[];
    projectFolderMap?: Map<string, string>;
    tagFolderMap?: Map<string, string>;
  } = {},
): ReturnType<typeof mapTasksToSearchItems> =>
  mapTasksToSearchItems(isArchive, tasks, projects, tags, projectFolderMap, tagFolderMap);

describe('search-items.util', () => {
  describe('mapTasksToSearchItems', () => {
    it('normalizes the title, and matches notes and link URLs in the body', () => {
      const [item] = mapTasks([
        createTask({
          title: 'Réunion Plan',
          notes: 'Call Bob',
          attachments: [
            { id: 'link', type: 'LINK', path: 'https://example.com/ticket?id=SP-123' },
          ],
        }),
      ]);
      expect(item.normTitle).toBe('reunion plan');
      expect(item.normBody).toContain('call bob');
      expect(item.normBody).toContain('https://example.com/ticket?id=sp-123');
      // The snippet is cut from the notes, not from the text for matching.
      expect(item.body).toBe('Call Bob');
    });

    it('leaves out file attachments and keeps separate URLs apart', () => {
      const [item] = mapTasks([
        createTask({
          attachments: [
            { id: 'file', type: 'FILE', path: '/private/file-only' },
            { id: 'one', type: 'LINK', path: 'https://example.com/end' },
            { id: 'two', type: 'LINK', path: 'https://example.com/start' },
            { id: 'legacy', type: 'LINK' },
          ],
        }),
      ]);
      expect(item.normBody).not.toContain('file-only');
      expect(item.normBody).not.toContain('endhttps');
    });

    it('resolves a subtask tag from its parent and shows the parent title', () => {
      const parent = createTask({ id: 'p', title: 'Parent', tagIds: ['tag-parent'] });
      const child = createTask({ id: 'c', parentId: 'p', tagIds: [] });
      const items = mapTasks([parent, child], {
        tags: [createTag({ id: 'tag-parent', title: 'Parent Tag' })],
      });
      const childItem = items.find((i) => i.id === 'c');
      expect(childItem?.tagId).toBe('tag-parent');
      expect(childItem?.parentTitle).toBe('Parent');
      expect(childItem?.scopeTagIds).toEqual(['tag-parent']);
    });

    it('shows the middle task as parent of a nested subtask; tags stay on the parent', () => {
      const r = createTask({
        id: 'R',
        title: 'Root',
        tagIds: ['tag-parent'],
        subTaskIds: ['M', 'G'],
      });
      const m = createTask({ id: 'M', title: 'Middle', parentId: 'R', tagIds: [] });
      const g = createTask({ id: 'G', parentId: 'R', nestedUnderId: 'M', tagIds: [] });
      const items = mapTasks([r, m, g], {
        tags: [createTag({ id: 'tag-parent', title: 'Parent Tag' })],
      });
      const gItem = items.find((i) => i.id === 'G');
      expect(gItem?.parentTitle).toBe('Middle');
      expect(gItem?.parentId).toBe('R');
      expect(gItem?.scopeTagIds).toEqual(['tag-parent']);
    });

    it('ignores nesting for archived tasks', () => {
      const r = createTask({ id: 'R', title: 'Root', subTaskIds: ['M', 'G'] });
      const m = createTask({ id: 'M', title: 'Middle', parentId: 'R' });
      const g = createTask({ id: 'G', parentId: 'R', nestedUnderId: 'M' });
      const items = mapTasks([r, m, g], { isArchive: true });
      expect(items.find((i) => i.id === 'G')?.parentTitle).toBe('Root');
    });

    it("prefers a subtask's own tag over its parent's (#7756)", () => {
      const parent = createTask({ id: 'p', tagIds: ['tag-parent'] });
      const child = createTask({ id: 'c', parentId: 'p', tagIds: ['tag-own'] });
      const items = mapTasks([parent, child], {
        tags: [createTag({ id: 'tag-parent' }), createTag({ id: 'tag-own' })],
      });
      const childItem = items.find((i) => i.id === 'c');
      expect(childItem?.tagId).toBe('tag-own');
      expect(childItem?.scopeTagIds).toEqual(['tag-own', 'tag-parent']);
    });

    it('lives in its project, with the folder path before the project title', () => {
      const [item] = mapTasks([createTask({ projectId: 'proj-1' })], {
        projects: [createProject({ id: 'proj-1', title: 'My Project' })],
        projectFolderMap: new Map([['proj-1', 'Folder 1 › Subfolder A']]),
      });
      expect(item.ctx.title).toBe('My Project');
      expect(item.contextPath).toBe('Folder 1 › Subfolder A › My Project');
      expect(item.color).toBe('#123456');
    });

    it('lives in its tag when it has no project', () => {
      const [item] = mapTasks([createTask({ projectId: '', tagIds: ['tag-1'] })], {
        tags: [createTag({ id: 'tag-1', title: 'My Tag' })],
        tagFolderMap: new Map([['tag-1', 'Tag Folder']]),
      });
      expect(item.ctx.title).toBe('My Tag');
      expect(item.contextPath).toBe('Tag Folder › My Tag');
      expect(item.color).toBe('#abcdef');
    });

    it('reflects done and archive state, newest done first (#7807)', () => {
      const [item] = mapTasks(
        [
          createTask({
            isDone: true,
            doneOn: 5000,
            modified: 3000,
            dueDay: '2026-12-01',
          }),
        ],
        { isArchive: true },
      );
      expect(item.isDone).toBeTrue();
      expect(item.isArchiveTask).toBeTrue();
      expect(item.doneOn).toBe(5000);
      expect(item.sortTime).toBe(5000);
      expect(item.dueDay).toBe('2026-12-01');
    });

    it('sorts open work by its last change', () => {
      const [item] = mapTasks([createTask({ modified: 3000, created: 1000 })]);
      expect(item.sortTime).toBe(3000);
    });

    it('handles a missing parent', () => {
      const [item] = mapTasks([createTask({ parentId: 'missing', tagIds: ['tag-1'] })]);
      expect(item.tagId).toBe('tag-1');
      expect(item.parentTitle).toBeNull();
    });

    it('falls back to a placeholder context when its project is gone', () => {
      const [item] = mapTasks([createTask({ projectId: 'missing' })], { projects: [] });
      expect(item.ctx.icon).toBe('help_outline');
    });

    it('does not crash when the task and its parent have no tag ids', () => {
      const parent = createTask({ id: 'p', tagIds: undefined as unknown as string[] });
      const child = createTask({
        id: 'c',
        parentId: 'p',
        tagIds: undefined as unknown as string[],
      });
      const childItem = mapTasks([parent, child]).find((i) => i.id === 'c');
      expect(childItem?.tagId).toBeUndefined();
      expect(childItem?.scopeTagIds).toEqual([]);
    });
  });

  describe('mapDeletedEntriesToSearchItems', () => {
    const deletedEntry = (
      task: Partial<Task>,
      subTasks: Task[] = [],
      deletedAt = 7000,
    ): RecentlyDeletedEntry => {
      const t = createTask(task);
      return { id: t.id, deletedAt, task: t, subTasks };
    };

    it('lists a deleted task as open, newest deletion first, matching its subtasks', () => {
      const [item] = mapDeletedEntriesToSearchItems(
        [
          deletedEntry({ id: 'gone', title: 'Parent', isDone: true }, [
            createTask({ id: 'sub', title: 'Hidden Child', parentId: 'gone' }),
          ]),
        ],
        new Set(),
        [createProject()],
        [createTag()],
        NO_FOLDERS,
        NO_FOLDERS,
      );
      expect(item.deletedEntry?.id).toBe('gone');
      expect(item.isDone).toBeFalse();
      expect(item.sortTime).toBe(7000);
      expect(item.normBody).toContain('hidden child');
    });

    it('leaves out a task that is live again', () => {
      const items = mapDeletedEntriesToSearchItems(
        [deletedEntry({ id: 'back' })],
        new Set(['back']),
        [createProject()],
        [createTag()],
        NO_FOLDERS,
        NO_FOLDERS,
      );
      expect(items).toEqual([]);
    });
  });

  describe('mapNotesToSearchItems', () => {
    it('titles a note with its first line and puts it in its project', () => {
      const [item] = mapNotesToSearchItems(
        [
          {
            id: 'n1',
            content: 'Important note\nSecond line',
            projectId: 'proj-1',
            created: 1000,
          } as Note,
        ],
        [createProject({ id: 'proj-1', title: 'My Project' })],
        new Map([['proj-1', 'Folder 1']]),
      );
      expect(item.title).toBe('Important note');
      expect(item.isNote).toBeTrue();
      expect(item.normBody).toContain('second line');
      expect(item.contextPath).toBe('Folder 1 › My Project');
    });

    it('leaves the marks of a heading or list out of the title', () => {
      const getTitle = (content: string): string =>
        mapNotesToSearchItems([{ id: 'n1', content } as Note], [], NO_FOLDERS)[0].title;
      expect(getTitle('## Launch plan\n- [ ] book room')).toBe('Launch plan');
      expect(getTitle('- [ ] book room')).toBe('book room');
      expect(getTitle('24. Dezember planen')).toBe('24. Dezember planen');
      expect(getTitle('# ')).toBe('Note');
    });

    it('puts a note without a project in Today', () => {
      const [item] = mapNotesToSearchItems(
        [{ id: 'n2', content: '', created: 1000 } as Note],
        [],
        NO_FOLDERS,
      );
      expect(item.title).toBe('Note');
      expect(item.ctx.id).toBe(TODAY_TAG.id);
      expect(item.tagId).toBe(TODAY_TAG.id);
    });
  });

  describe('projects and tags (#10223)', () => {
    it('maps a project, with its folder path', () => {
      const [item] = mapProjectsToSearchItems(
        [createProject({ id: 'proj-x', title: 'Marketing' })],
        new Map([['proj-x', 'Work']]),
      );
      expect(item.isProject).toBeTrue();
      expect(item.normTitle).toBe('marketing');
      expect(item.contextPath).toBe('Work');
    });

    it('maps a tag', () => {
      const [item] = mapTagsToSearchItems(
        [createTag({ id: 'tag-x', title: 'Urgent' })],
        NO_FOLDERS,
      );
      expect(item.isTag).toBeTrue();
      expect(item.tagId).toBe('tag-x');
      expect(item.contextPath).toBe('');
    });
  });
});

describe('mapRepeatCfgsToSearchItems', () => {
  const TODAY = '2026-12-10';

  const createCfg = (overrides: Partial<TaskRepeatCfg> = {}): TaskRepeatCfg => ({
    ...DEFAULT_TASK_REPEAT_CFG,
    id: 'cfg-1',
    title: 'Réunion',
    projectId: 'proj-1',
    repeatCycle: 'DAILY',
    repeatEvery: 7,
    startDate: '2026-12-03',
    lastTaskCreationDay: TODAY,
    ...overrides,
  });

  const mapCfgs = (
    cfgs: TaskRepeatCfg[],
    openIds: string[] = [],
  ): ReturnType<typeof mapRepeatCfgsToSearchItems> =>
    mapRepeatCfgsToSearchItems(
      cfgs,
      openIds,
      TODAY,
      (cfg) => `rule of ${cfg.id}`,
      [createProject()],
      [createTag()],
      NO_FOLDERS,
      NO_FOLDERS,
    );

  it('maps a series with its rule, next day, notes and project', () => {
    const cfg = createCfg({ notes: 'Room 5' });
    expect(mapCfgs([cfg])).toEqual([
      jasmine.objectContaining({
        id: 'cfg-1',
        title: 'Réunion',
        normTitle: 'reunion',
        normBody: 'room 5',
        projectId: 'proj-1',
        contextPath: 'Test Project',
        isDone: false,
        dueDay: '2026-12-17',
        repeatCfg: cfg,
        repeatRule: 'rule of cfg-1',
      }),
    ]);
  });

  it('leaves out a series that has an open copy', () => {
    const cfgs = [createCfg(), createCfg({ id: 'cfg-2' })];
    expect(mapCfgs(cfgs, ['cfg-1']).map((item) => item.id)).toEqual(['cfg-2']);
  });

  it('names no day for a paused or ended series', () => {
    const cfgs = [createCfg({ isPaused: true }), createCfg({ repeatUntilDay: TODAY })];
    expect(mapCfgs(cfgs).map((item) => item.dueDay)).toEqual([null, null]);
  });
});

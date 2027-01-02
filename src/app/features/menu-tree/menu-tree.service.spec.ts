import { TestBed } from '@angular/core/testing';
import { MenuTreeService } from './menu-tree.service';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import {
  MenuTreeFolderNode,
  MenuTreeKind,
  MenuTreeTreeNode,
  MenuTreeViewFolderNode,
  MenuTreeViewNode,
} from './store/menu-tree.model';
import { menuTreeFeatureKey } from './store/menu-tree.reducer';
import {
  selectMenuTreeProjectTree,
  selectMenuTreeTagTree,
} from './store/menu-tree.selectors';
import { selectAllProjects } from '../project/store/project.selectors';
import { selectAllTags } from '../tag/store/tag.reducer';
import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';
import { INBOX_PROJECT } from '../project/project.const';
import { TODAY_TAG } from '../tag/tag.const';

describe('MenuTreeService', () => {
  let service: MenuTreeService;
  let store: MockStore;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MenuTreeService,
        provideMockStore({
          initialState: {
            [menuTreeFeatureKey]: {
              projectTree: [],
              tagTree: [],
            },
          },
        }),
      ],
    });

    store = TestBed.inject(MockStore);
    store.overrideSelector(selectAllProjects, []);
    store.overrideSelector(selectAllTags, []);
    service = TestBed.inject(MenuTreeService);
  });

  afterEach(() => {
    store.resetSelectors();
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  describe('buildProjectListInTreeOrder', () => {
    const createProject = (id: string, title: string): Project =>
      ({
        id,
        title,
        taskIds: [],
        backlogTaskIds: [],
        noteIds: [],
      }) as unknown as Project;

    it('should flatten projects depth-first in menu tree order and append missing projects', () => {
      const mockProjectTree: MenuTreeTreeNode[] = [
        {
          id: 'folder-1',
          k: MenuTreeKind.FOLDER,
          name: 'Folder 1',
          children: [
            {
              id: 'project-2',
              k: MenuTreeKind.PROJECT,
            },
            {
              id: 'folder-2',
              k: MenuTreeKind.FOLDER,
              name: 'Folder 2',
              children: [
                {
                  id: 'project-4',
                  k: MenuTreeKind.PROJECT,
                },
              ],
            },
          ],
        },
        {
          id: 'project-1',
          k: MenuTreeKind.PROJECT,
        },
      ];
      store.overrideSelector(selectMenuTreeProjectTree, mockProjectTree);
      store.refreshState();

      const projects = [
        createProject('project-1', 'Project 1'),
        createProject('project-2', 'Project 2'),
        createProject('project-3', 'Project 3'),
        createProject('project-4', 'Project 4'),
      ];

      expect(service.buildProjectListInTreeOrder(projects).map((p) => p.id)).toEqual([
        'project-2',
        'project-4',
        'project-1',
        'project-3',
      ]);
    });
  });

  describe('buildTagListInTreeOrder', () => {
    const createTag = (id: string, title: string): Tag =>
      ({
        id,
        title,
        taskIds: [],
      }) as unknown as Tag;

    it('should flatten tags depth-first in menu tree order and append missing tags', () => {
      const mockTagTree: MenuTreeTreeNode[] = [
        {
          id: 'tag-2',
          k: MenuTreeKind.TAG,
        },
        {
          id: 'folder-1',
          k: MenuTreeKind.FOLDER,
          name: 'Folder 1',
          children: [
            {
              id: 'tag-4',
              k: MenuTreeKind.TAG,
            },
            {
              id: 'folder-2',
              k: MenuTreeKind.FOLDER,
              name: 'Folder 2',
              children: [
                {
                  id: 'tag-1',
                  k: MenuTreeKind.TAG,
                },
              ],
            },
          ],
        },
      ];
      store.overrideSelector(selectMenuTreeTagTree, mockTagTree);
      store.refreshState();

      const tags = [
        createTag('tag-1', 'Tag 1'),
        createTag('tag-2', 'Tag 2'),
        createTag('tag-3', 'Tag 3'),
        createTag('tag-4', 'Tag 4'),
      ];

      expect(service.buildTagListInTreeOrder(tags).map((t) => t.id)).toEqual([
        'tag-2',
        'tag-4',
        'tag-1',
        'tag-3',
      ]);
    });
  });

  describe('projectFolderMap', () => {
    it('should map projects with duplicate names to their parent paths with chevrons', () => {
      const mockProjectTree: MenuTreeTreeNode[] = [
        {
          id: 'folder-1',
          k: MenuTreeKind.FOLDER,
          name: 'Folder 1',
          children: [
            {
              id: 'project-1',
              k: MenuTreeKind.PROJECT,
            },
            {
              id: 'subfolder-1',
              k: MenuTreeKind.FOLDER,
              name: 'Subfolder A',
              children: [
                {
                  id: 'project-2',
                  k: MenuTreeKind.PROJECT,
                },
              ],
            },
          ],
        },
        {
          id: 'project-3',
          k: MenuTreeKind.PROJECT,
        },
      ];

      store.overrideSelector(selectAllProjects, [
        { id: 'project-1', title: 'Marketing' },
        { id: 'project-2', title: 'Marketing' },
        { id: 'project-3', title: 'Unique' },
      ] as any);
      store.overrideSelector(selectMenuTreeProjectTree, mockProjectTree);
      store.refreshState();

      const folderMap = service.projectFolderMap();
      expect(folderMap.get('project-1')).toBe('Folder 1');
      expect(folderMap.get('project-2')).toBe('Folder 1 › Subfolder A');
      expect(folderMap.get('project-3')).toBeUndefined();
    });

    it('should still provide a folder path for a duplicate project even if the other duplicate project is excluded from a candidate list', () => {
      const mockProjectTree: MenuTreeTreeNode[] = [
        {
          id: 'folder-1',
          k: MenuTreeKind.FOLDER,
          name: 'Folder 1',
          children: [
            {
              id: 'project-1',
              k: MenuTreeKind.PROJECT,
            },
          ],
        },
        {
          id: 'folder-2',
          k: MenuTreeKind.FOLDER,
          name: 'Folder 2',
          children: [
            {
              id: 'project-2',
              k: MenuTreeKind.PROJECT,
            },
          ],
        },
      ];

      store.overrideSelector(selectAllProjects, [
        { id: 'project-1', title: 'Marketing' },
        { id: 'project-2', title: 'Marketing' },
      ] as any);
      store.overrideSelector(selectMenuTreeProjectTree, mockProjectTree);
      store.refreshState();

      // Simulate move menu candidates by filtering out the current project (project-1)
      const moveMenuCandidates = [{ id: 'project-2', title: 'Marketing' }];

      const folderMap = service.projectFolderMap();

      // The excluded project (project-1) still contributes to duplicate counting globally,
      // so the visible candidate (project-2) in the move menu still receives its folder path disambiguation.
      const candidate = moveMenuCandidates[0];
      const folderPath = folderMap.get(candidate.id);
      expect(folderPath).toBe('Folder 2');
    });

    // Pickers show hidden projects, so they need folder paths too (#11190).
    it('should provide folder paths for projects hidden from the menu but not archived ones', () => {
      const mockProjectTree: MenuTreeTreeNode[] = [
        {
          id: 'folder-1',
          k: MenuTreeKind.FOLDER,
          name: 'Folder 1',
          children: [
            { id: 'project-1', k: MenuTreeKind.PROJECT },
            { id: 'project-archived', k: MenuTreeKind.PROJECT },
          ],
        },
        {
          id: 'folder-2',
          k: MenuTreeKind.FOLDER,
          name: 'Folder 2',
          children: [{ id: 'project-2', k: MenuTreeKind.PROJECT }],
        },
      ];

      store.overrideSelector(selectAllProjects, [
        { id: 'project-1', title: 'Marketing', isHiddenFromMenu: true },
        { id: 'project-2', title: 'Marketing' },
        { id: 'project-archived', title: 'Marketing', isArchived: true },
      ] as any);
      store.overrideSelector(selectMenuTreeProjectTree, mockProjectTree);
      store.refreshState();

      const folderMap = service.projectFolderMap();
      expect(folderMap.get('project-1')).toBe('Folder 1');
      expect(folderMap.get('project-2')).toBe('Folder 2');
      expect(folderMap.get('project-archived')).toBeUndefined();
    });
  });

  describe('tagFolderMap', () => {
    it('should map tags with duplicate names to their parent paths with chevrons', () => {
      const mockTagTree: MenuTreeTreeNode[] = [
        {
          id: 'folder-2',
          k: MenuTreeKind.FOLDER,
          name: 'Folder 2',
          children: [
            {
              id: 'tag-1',
              k: MenuTreeKind.TAG,
            },
          ],
        },
      ];

      store.overrideSelector(selectAllTags, [
        { id: 'tag-1', title: 'DuplicateTag' },
        { id: 'tag-2', title: 'DuplicateTag' },
      ] as any);
      store.overrideSelector(selectMenuTreeTagTree, mockTagTree);
      store.refreshState();

      const folderMap = service.tagFolderMap();
      expect(folderMap.get('tag-1')).toBe('Folder 2');
    });
  });

  describe('buildTagListInTreeOrder', () => {
    it('should return tags in sidebar (tree) order, descending into folders', () => {
      const tags = [
        { id: 'tag-1', title: 'Tag 1' },
        { id: 'tag-2', title: 'Tag 2' },
        { id: 'tag-3', title: 'Tag 3' },
      ] as any[];
      // Stored order is intentionally not alphabetical: tag-3, folder(tag-1), tag-2
      const tree: MenuTreeTreeNode[] = [
        { id: 'tag-3', k: MenuTreeKind.TAG },
        {
          id: 'folder-1',
          k: MenuTreeKind.FOLDER,
          name: 'Folder',
          children: [{ id: 'tag-1', k: MenuTreeKind.TAG }],
        },
        { id: 'tag-2', k: MenuTreeKind.TAG },
      ];
      store.overrideSelector(selectMenuTreeTagTree, tree);
      store.refreshState();

      expect(service.buildTagListInTreeOrder(tags).map((t) => t.id)).toEqual([
        'tag-3',
        'tag-1',
        'tag-2',
      ]);
    });

    it('should append tags missing from the stored tree at the end', () => {
      const tags = [
        { id: 'tag-1', title: 'Tag 1' },
        { id: 'tag-2', title: 'Tag 2' },
      ] as any[];
      const tree: MenuTreeTreeNode[] = [{ id: 'tag-2', k: MenuTreeKind.TAG }];
      store.overrideSelector(selectMenuTreeTagTree, tree);
      store.refreshState();

      expect(service.buildTagListInTreeOrder(tags).map((t) => t.id)).toEqual([
        'tag-2',
        'tag-1',
      ]);
    });
  });

  describe('persistProjectViewTree', () => {
    const project = (id: string, changes: Partial<Project> = {}): Project =>
      ({ id, title: id, ...changes }) as Project;
    const [A, B, C] = ['a', 'b', 'c'].map((id) => project(id));
    const node = (id: string): MenuTreeTreeNode => ({ id, k: MenuTreeKind.PROJECT });
    const folder = (id: string, ...children: MenuTreeTreeNode[]): MenuTreeTreeNode => ({
      id,
      k: MenuTreeKind.FOLDER,
      name: id,
      isExpanded: true,
      children,
    });
    const asText = (nodes: MenuTreeTreeNode[]): string =>
      nodes
        .map((n) =>
          n.k === MenuTreeKind.FOLDER ? `${n.id}(${asText(n.children)})` : n.id,
        )
        .join(' ');

    let persistedTree: () => string;

    beforeEach(() => {
      const dispatchSpy = spyOn(store, 'dispatch');
      persistedTree = () =>
        asText(
          (
            dispatchSpy.calls.mostRecent().args[0] as unknown as {
              tree: MenuTreeTreeNode[];
            }
          ).tree,
        );
      store.overrideSelector(selectAllProjects, [
        ...[A, B, C],
        project('hidden', { isHiddenFromMenu: true }),
        project('archived', { isArchived: true }),
        project('nested', { isArchived: true }),
      ]);
      store.overrideSelector(selectMenuTreeProjectTree, [
        folder(
          'work',
          node('a'),
          node('hidden'),
          node('b'),
          folder('old', node('nested')),
        ),
        node('archived'),
        node('deleted'),
        node('c'),
      ]);
      store.refreshState();
    });

    it('keeps projects that the menu does not show, but no deleted one', () => {
      service.persistProjectViewTree(service.buildProjectViewTree([A, B, C]));

      expect(persistedTree()).toBe('work(a hidden b old(nested)) archived c');
    });

    it('keeps them behind what they followed when the order changes', () => {
      const [work, c] = service.buildProjectViewTree([A, B, C]) as [
        MenuTreeViewFolderNode,
        MenuTreeViewNode,
      ];
      const [a, b, old] = work.children;

      service.persistProjectViewTree([c, { ...work, children: [old, b, a] }]);
      expect(persistedTree()).toBe('c work(old(nested) b a hidden) archived');

      // What it followed has left the folder.
      service.persistProjectViewTree([a, { ...work, children: [b, old] }, c]);
      expect(persistedTree()).toBe('a work(hidden b old(nested)) archived c');
    });
  });

  describe('addProjectToFolder / addTagToFolder', () => {
    const folderNode = (
      id: string,
      children: MenuTreeTreeNode[] = [],
    ): MenuTreeTreeNode => ({
      id,
      k: MenuTreeKind.FOLDER,
      name: `Folder ${id}`,
      isExpanded: false,
      children,
    });

    let dispatchSpy: jasmine.Spy;
    beforeEach(() => {
      dispatchSpy = spyOn(store, 'dispatch');
    });

    const lastTree = (): MenuTreeTreeNode[] =>
      (dispatchSpy.calls.mostRecent().args[0] as { tree: MenuTreeTreeNode[] }).tree;

    it('inserts a project into the target folder and persists via updateProjectTree', () => {
      store.overrideSelector(selectMenuTreeProjectTree, [folderNode('folder-1')]);
      store.refreshState();

      service.addProjectToFolder('p-1', 'folder-1');

      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      const action = dispatchSpy.calls.mostRecent().args[0] as { type: string };
      expect(action.type).toBe('[MenuTree] Update Project Tree');
      const folder = lastTree()[0] as MenuTreeFolderNode;
      expect(folder.id).toBe('folder-1');
      expect(folder.children.map((c) => c.id)).toEqual(['p-1']);
      expect(folder.isExpanded).toBeTrue();
    });

    it('appends the project at root when folderId is null', () => {
      store.overrideSelector(selectMenuTreeProjectTree, []);
      store.refreshState();

      service.addProjectToFolder('p-1', null);

      expect(lastTree().map((n) => n.id)).toEqual(['p-1']);
    });

    it('falls back to a root append when the target folder no longer exists', () => {
      store.overrideSelector(selectMenuTreeProjectTree, []);
      store.refreshState();

      service.addProjectToFolder('p-1', 'missing-folder');

      expect(lastTree().map((n) => n.id)).toEqual(['p-1']);
      expect(lastTree()[0].k).toBe(MenuTreeKind.PROJECT);
    });

    it('moves a tag already at root into the folder without duplicating it', () => {
      store.overrideSelector(selectMenuTreeTagTree, [
        folderNode('folder-1'),
        { id: 't-1', k: MenuTreeKind.TAG },
      ]);
      store.refreshState();

      service.addTagToFolder('t-1', 'folder-1');

      const action = dispatchSpy.calls.mostRecent().args[0] as { type: string };
      expect(action.type).toBe('[MenuTree] Update Tag Tree');
      // removed from root, present only inside the folder
      expect(lastTree().map((n) => n.id)).toEqual(['folder-1']);
      const folder = lastTree()[0] as MenuTreeFolderNode;
      expect(folder.children.map((c) => c.id)).toEqual(['t-1']);
    });

    it('applies a batch of project moves as a single updateProjectTree', () => {
      store.overrideSelector(selectMenuTreeProjectTree, [
        folderNode('folder-1', [{ id: 'p-1', k: MenuTreeKind.PROJECT }]),
        folderNode('folder-2'),
        { id: 'p-2', k: MenuTreeKind.PROJECT },
      ]);
      store.refreshState();

      service.moveProjectsToFolders([
        { projectId: 'p-1', folderId: 'folder-2' },
        { projectId: 'p-2', folderId: 'folder-2' },
      ]);

      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      const [folder1, folder2, ...rest] = lastTree() as MenuTreeFolderNode[];
      expect(folder1.children).toEqual([]);
      expect(folder2.children.map((c) => c.id)).toEqual(['p-1', 'p-2']);
      expect(rest).toEqual([]);
    });

    it('does not dispatch for an empty batch', () => {
      service.moveProjectsToFolders([]);

      expect(dispatchSpy).not.toHaveBeenCalled();
    });
  });

  describe('sortProjectTreeByName / sortTagTreeByName', () => {
    let dispatchSpy: jasmine.Spy;
    beforeEach(() => {
      dispatchSpy = spyOn(store, 'dispatch');
    });

    const lastAction = (): { type: string; tree: MenuTreeTreeNode[] } =>
      dispatchSpy.calls.mostRecent().args[0] as {
        type: string;
        tree: MenuTreeTreeNode[];
      };

    it('persists projects A–Z via updateProjectTree, leaving the inbox out', () => {
      store.overrideSelector(selectAllProjects, [
        { id: INBOX_PROJECT.id, title: 'Inbox' },
        { id: 'p-b', title: 'Beta' },
        { id: 'p-a', title: 'Alpha' },
      ] as Project[]);
      store.overrideSelector(selectMenuTreeProjectTree, [
        { k: MenuTreeKind.PROJECT, id: 'p-b' },
      ]);
      store.refreshState();

      expect(service.sortProjectTreeByName()).not.toBeNull();

      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(lastAction().type).toBe('[MenuTree] Update Project Tree');
      expect(lastAction().tree.map((node) => node.id)).toEqual(['p-a', 'p-b']);
    });

    it('persists tags A–Z via updateTagTree, leaving the Today tag out', () => {
      store.overrideSelector(selectAllTags, [
        { id: TODAY_TAG.id, title: 'Today' },
        { id: 't-z', title: 'zzz' },
        { id: 't-a', title: 'aaa' },
      ] as Tag[]);
      store.overrideSelector(selectMenuTreeTagTree, [
        { k: MenuTreeKind.TAG, id: 't-z' },
        { k: MenuTreeKind.TAG, id: 't-a' },
      ]);
      store.refreshState();

      expect(service.sortTagTreeByName()).not.toBeNull();

      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(lastAction().type).toBe('[MenuTree] Update Tag Tree');
      expect(lastAction().tree.map((node) => node.id)).toEqual(['t-a', 't-z']);
    });

    it('dispatches nothing when the tree is already sorted', () => {
      store.overrideSelector(selectAllTags, [
        { id: 't-a', title: 'aaa' },
        { id: 't-z', title: 'zzz' },
      ] as Tag[]);
      store.overrideSelector(selectMenuTreeTagTree, [
        { k: MenuTreeKind.TAG, id: 't-a' },
        { k: MenuTreeKind.TAG, id: 't-z' },
      ]);
      store.refreshState();

      expect(service.sortTagTreeByName()).toBeNull();
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    describe('undo', () => {
      const unsortedTree: MenuTreeTreeNode[] = [
        { k: MenuTreeKind.TAG, id: 't-z' },
        { k: MenuTreeKind.TAG, id: 't-a' },
      ];

      // MockStore ignores dispatches, so mirror the sort into the stored tree
      // the way the real reducer would.
      let sortedTree: MenuTreeTreeNode[];
      const sortAndStore = (): (() => boolean) => {
        store.overrideSelector(selectAllTags, [
          { id: 't-z', title: 'zzz' },
          { id: 't-a', title: 'aaa' },
        ] as Tag[]);
        store.overrideSelector(selectMenuTreeTagTree, unsortedTree);
        store.refreshState();
        const undo = service.sortTagTreeByName() as () => boolean;
        sortedTree = lastAction().tree;
        store.overrideSelector(selectMenuTreeTagTree, sortedTree);
        store.refreshState();
        dispatchSpy.calls.reset();
        return undo;
      };

      it('restores the pre-sort tree while the tree is unchanged', () => {
        const undo = sortAndStore();

        expect(undo()).toBeTrue();
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(lastAction().type).toBe('[MenuTree] Update Tag Tree');
        expect(lastAction().tree).toBe(unsortedTree);
      });

      it('does not revert a folder created after the sort', () => {
        const undo = sortAndStore();
        store.overrideSelector(selectMenuTreeTagTree, [
          ...sortedTree,
          {
            k: MenuTreeKind.FOLDER,
            id: 'f-new',
            name: 'New folder',
            isExpanded: true,
            children: [],
          },
        ]);
        store.refreshState();

        expect(undo()).toBeFalse();
        expect(dispatchSpy).not.toHaveBeenCalled();
      });
    });
  });
});

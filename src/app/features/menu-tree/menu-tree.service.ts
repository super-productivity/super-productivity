import { Injectable, Signal, computed, inject } from '@angular/core';
import { Store } from '@ngrx/store';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs/operators';
import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';
import { TODAY_TAG } from '../tag/tag.const';
import { INBOX_PROJECT } from '../project/project.const';
import {
  MenuTreeFolderNode,
  MenuTreeKind,
  MenuTreeProjectNode,
  MenuTreeTagNode,
  MenuTreeTreeNode,
  MenuTreeViewFolderNode,
  MenuTreeViewNode,
  MenuTreeViewProjectNode,
  MenuTreeViewTagNode,
} from './store/menu-tree.model';
import {
  selectMenuTreeProjectTree,
  selectMenuTreeTagTree,
} from './store/menu-tree.selectors';
import { selectAllProjects } from '../project/store/project.selectors';
import { selectAllTags } from '../tag/store/tag.reducer';
import {
  updateProjectTree,
  updateTagTree,
  deleteFolder,
  updateFolder,
} from './store/menu-tree.actions';
import { sortMenuTreeByName } from './sort-menu-tree-by-name';

@Injectable({ providedIn: 'root' })
export class MenuTreeService {
  private readonly _store = inject(Store);

  private readonly _projectTree = toSignal(
    this._store.select(selectMenuTreeProjectTree),
    {
      initialValue: [] as MenuTreeTreeNode[],
    },
  );
  private readonly _tagTree = toSignal(this._store.select(selectMenuTreeTagTree), {
    initialValue: [] as MenuTreeTreeNode[],
  });

  private readonly _allProjects = toSignal(this._store.select(selectAllProjects), {
    initialValue: [] as Project[],
  });
  private readonly _allTags = toSignal(this._store.select(selectAllTags), {
    initialValue: [] as Tag[],
  });

  readonly projectTree = computed(() => this._projectTree());
  readonly tagTree = computed(() => this._tagTree());

  readonly projectFolderMap = computed(() => {
    // keep menu-hidden projects: pickers still offer them and need their paths (#11190)
    const projects = this._allProjects().filter((p) => !p.isArchived);
    return this._buildFolderMap(projects, this.projectTree(), MenuTreeKind.PROJECT);
  });

  readonly tagFolderMap = computed(() => {
    const tags = this._allTags().filter((t) => t.id !== TODAY_TAG.id);
    return this._buildFolderMap(tags, this.tagTree(), MenuTreeKind.TAG);
  });

  private _buildFolderMap<T extends { id: string; title: string }>(
    entities: T[],
    tree: MenuTreeTreeNode[],
    kind: MenuTreeKind,
  ): Map<string, string> {
    const entityMap = new Map<string, T>();
    const titleCounts = new Map<string, number>();

    for (const item of entities) {
      entityMap.set(item.id, item);
      const title = item.title.trim().toLowerCase();
      titleCounts.set(title, (titleCounts.get(title) || 0) + 1);
    }

    const folderMap = new Map<string, string>();
    const walk = (nodes: MenuTreeTreeNode[], path: string[] = []): void => {
      for (const node of nodes) {
        if (node.k === kind) {
          if (path.length > 0) {
            const item = entityMap.get(node.id);
            if (item) {
              const titleKey = item.title.trim().toLowerCase();
              if ((titleCounts.get(titleKey) || 0) > 1) {
                folderMap.set(node.id, path.join(' › '));
              }
            }
          }
        } else if (node.k === MenuTreeKind.FOLDER) {
          walk(node.children, [...path, node.name]);
        }
      }
    };
    walk(tree);
    return folderMap;
  }

  readonly projectFolders$ = this._store
    .select(selectMenuTreeProjectTree)
    .pipe(map((tree) => this._collectFolders(tree)));

  hasProjectTree(): boolean {
    return this.projectTree().length > 0;
  }

  hasTagTree(): boolean {
    return this.tagTree().length > 0;
  }

  initializeProjectTree(projects: Project[]): void {
    const tree = projects.map<MenuTreeProjectNode>((project) => ({
      k: MenuTreeKind.PROJECT,
      id: project.id,
      projectId: project.id,
    }));
    this.setProjectTree(tree);
  }

  initializeTagTree(tags: Tag[]): void {
    const tree = tags.map<MenuTreeTagNode>((tag) => ({
      k: MenuTreeKind.TAG,
      id: tag.id,
      tagId: tag.id,
    }));
    this.setTagTree(tree);
  }

  buildProjectViewTree(projects: Project[]): MenuTreeViewNode[] {
    return this._buildViewTree({
      storedTree: this.projectTree(),
      items: projects,
      getId: (project) => project.id,
      createViewNode: (project): MenuTreeViewProjectNode => ({
        k: MenuTreeKind.PROJECT,
        project,
      }),
      itemType: MenuTreeKind.PROJECT,
    });
  }

  buildTagViewTree(tags: Tag[]): MenuTreeViewNode[] {
    return this._buildViewTree({
      storedTree: this.tagTree(),
      items: tags,
      getId: (tag) => tag.id,
      createViewNode: (tag): MenuTreeViewTagNode => ({
        k: MenuTreeKind.TAG,
        tag,
      }),
      itemType: MenuTreeKind.TAG,
    });
  }

  buildProjectListInTreeOrder(projects: Project[]): Project[] {
    return this._buildListInTreeOrder({
      storedTree: this.projectTree(),
      items: projects,
      itemType: MenuTreeKind.PROJECT,
    });
  }

  buildTagListInTreeOrder(tags: Tag[]): Tag[] {
    return this._buildListInTreeOrder({
      storedTree: this.tagTree(),
      items: tags,
      itemType: MenuTreeKind.TAG,
    });
  }

  setProjectTree(tree: MenuTreeTreeNode[]): void {
    this._store.dispatch(updateProjectTree({ tree }));
  }

  setTagTree(tree: MenuTreeTreeNode[]): void {
    this._store.dispatch(updateTagTree({ tree }));
  }

  persistProjectViewTree(viewNodes: MenuTreeViewNode[]): void {
    const shown = this._viewToStoredTree(viewNodes, MenuTreeKind.PROJECT);
    this.setProjectTree(this._addProjectsNotShown(shown));
  }

  persistTagViewTree(viewNodes: MenuTreeViewNode[]): void {
    const stored = this._viewToStoredTree(viewNodes, MenuTreeKind.TAG);
    this.setTagTree(stored);
  }

  /**
   * One-time A–Z sort of the sidebar tree, persisted through the existing
   * `updateProjectTree`/`updateTagTree` op like a drag-reorder, so one click is
   * one op. Returns null and dispatches nothing when the order already matches;
   * otherwise returns an undo (see {@link _sortTreeByName}).
   */
  sortProjectTreeByName(): (() => boolean) | null {
    return this._sortTreeByName(
      this.projectTree,
      MenuTreeKind.PROJECT,
      this._allProjects().filter((project) => project.id !== INBOX_PROJECT.id),
      (tree) => this.setProjectTree(tree),
    );
  }

  sortTagTreeByName(): (() => boolean) | null {
    return this._sortTreeByName(
      this.tagTree,
      MenuTreeKind.TAG,
      this._allTags().filter((tag) => tag.id !== TODAY_TAG.id),
      (tree) => this.setTagTree(tree),
    );
  }

  /**
   * The returned undo restores the whole pre-sort tree, so it only does so
   * while the stored tree is still the sorted one. Any later tree change (a new
   * folder, a drag, a synced edit) replaces the stored tree reference, and undo
   * then returns false instead of reverting that change along with the sort.
   */
  private _sortTreeByName(
    tree: Signal<MenuTreeTreeNode[]>,
    itemKind: MenuTreeKind.PROJECT | MenuTreeKind.TAG,
    items: readonly { id: string; title: string }[],
    setTree: (tree: MenuTreeTreeNode[]) => void,
  ): (() => boolean) | null {
    const previous = tree();
    const sorted = sortMenuTreeByName(previous, itemKind, items);
    if (JSON.stringify(sorted) === JSON.stringify(previous)) {
      return null;
    }
    setTree(sorted);
    return () => {
      if (tree() !== sorted) {
        return false;
      }
      setTree(previous);
      return true;
    };
  }

  createProjectFolder(name: string, parentFolderId?: string | null): void {
    this._createFolder({
      name,
      parentFolderId: parentFolderId ?? null,
      treeKind: MenuTreeKind.PROJECT,
    });
  }

  createTagFolder(name: string, parentFolderId?: string | null): void {
    this._createFolder({
      name,
      parentFolderId: parentFolderId ?? null,
      treeKind: MenuTreeKind.TAG,
    });
  }

  deleteFolderFromProject(folderId: string): void {
    this._store.dispatch(deleteFolder({ folderId, treeType: MenuTreeKind.PROJECT }));
  }

  deleteFolderFromTag(folderId: string): void {
    this._store.dispatch(deleteFolder({ folderId, treeType: MenuTreeKind.TAG }));
  }

  updateFolderInProject(folderId: string, name: string): void {
    this._store.dispatch(
      updateFolder({ folderId, name, treeType: MenuTreeKind.PROJECT }),
    );
  }

  updateFolderInTag(folderId: string, name: string): void {
    this._store.dispatch(updateFolder({ folderId, name, treeType: MenuTreeKind.TAG }));
  }

  findFolderInTree(
    folderId: string,
    tree: MenuTreeTreeNode[],
  ): MenuTreeFolderNode | null {
    for (const node of tree) {
      if (node.id === folderId && node.k === MenuTreeKind.FOLDER) {
        return node;
      }
      if (node.k === MenuTreeKind.FOLDER) {
        const found = this.findFolderInTree(folderId, node.children);
        if (found) {
          return found;
        }
      }
    }
    return null;
  }

  private _buildViewTree<T extends { id: string }>(options: {
    storedTree: MenuTreeTreeNode[];
    items: T[];
    getId: (item: T) => string;
    createViewNode: (item: T) => MenuTreeViewNode;
    itemType: MenuTreeKind;
  }): MenuTreeViewNode[] {
    const { storedTree, items, getId, createViewNode, itemType } = options;
    const itemMap = new Map(items.map((item) => [getId(item), item]));
    const usedIds = new Set<string>();

    const mapNode = (node: MenuTreeTreeNode): MenuTreeViewNode | null => {
      if (node.k === MenuTreeKind.FOLDER) {
        const children = node.children
          .map((child) => mapNode(child))
          .filter((child): child is MenuTreeViewNode => child !== null);
        return {
          k: MenuTreeKind.FOLDER,
          id: node.id,
          name: node.name,
          isExpanded: node.isExpanded ?? true,
          children,
        } satisfies MenuTreeViewFolderNode;
      }

      if (itemType === MenuTreeKind.PROJECT && node.k === MenuTreeKind.PROJECT) {
        const project = itemMap.get(node.id);
        if (!project) {
          return null;
        }
        usedIds.add(node.id);
        return createViewNode(project) as MenuTreeViewProjectNode;
      }

      if (itemType === MenuTreeKind.TAG && node.k === MenuTreeKind.TAG) {
        const tag = itemMap.get(node.id);
        if (!tag) {
          return null;
        }
        usedIds.add(node.id);
        return createViewNode(tag) as MenuTreeViewTagNode;
      }

      return null;
    };

    const viewNodes = storedTree
      .map((node) => mapNode(node))
      .filter((node): node is MenuTreeViewNode => node !== null);

    // Append items missing from stored tree
    items.forEach((item) => {
      const id = getId(item);
      if (!usedIds.has(id)) {
        viewNodes.push(createViewNode(item));
      }
    });

    return viewNodes;
  }

  private _viewToStoredTree(
    nodes: MenuTreeViewNode[],
    itemType: MenuTreeKind,
  ): MenuTreeTreeNode[] {
    const mapNode = (node: MenuTreeViewNode): MenuTreeTreeNode | null => {
      if (node.k === MenuTreeKind.FOLDER) {
        const children = node.children
          .map((child) => mapNode(child))
          .filter((child): child is MenuTreeTreeNode => child !== null);
        return {
          k: MenuTreeKind.FOLDER,
          id: node.id,
          name: node.name,
          isExpanded: node.isExpanded,
          children,
        } satisfies MenuTreeFolderNode;
      }

      if (itemType === MenuTreeKind.PROJECT && node.k === MenuTreeKind.PROJECT) {
        return {
          k: MenuTreeKind.PROJECT,
          id: node.project.id,
        } satisfies MenuTreeProjectNode;
      }

      if (itemType === MenuTreeKind.TAG && node.k === MenuTreeKind.TAG) {
        return {
          k: MenuTreeKind.TAG,
          id: node.tag.id,
        } satisfies MenuTreeTagNode;
      }

      return null;
    };

    return nodes
      .map((node) => mapNode(node))
      .filter((node): node is MenuTreeTreeNode => node !== null);
  }

  /**
   * The menu shows neither hidden nor archived projects, so a tree made from its
   * rows lacks them. Each one stays in its folder, behind what it followed there,
   * and is in its old place when it shows again.
   */
  private _addProjectsNotShown(shownTree: MenuTreeTreeNode[]): MenuTreeTreeNode[] {
    const storedTree = this.projectTree();
    const missingIds = new Set(this._allProjects().map((project) => project.id));
    const removeShown = (nodes: MenuTreeTreeNode[]): void =>
      nodes.forEach((node) =>
        node.k === MenuTreeKind.FOLDER
          ? removeShown(node.children)
          : missingIds.delete(node.id),
      );
    removeShown(shownTree);

    const merge = (
      shown: MenuTreeTreeNode[],
      stored: MenuTreeTreeNode[],
    ): MenuTreeTreeNode[] => {
      const nodes = shown.map((node) =>
        node.k === MenuTreeKind.FOLDER
          ? {
              ...node,
              children: merge(
                node.children,
                this.findFolderInTree(node.id, storedTree)?.children ?? [],
              ),
            }
          : node,
      );
      let insertAt = 0;
      for (const node of stored) {
        const index = nodes.findIndex(({ k, id }) => k === node.k && id === node.id);
        if (index >= 0) {
          insertAt = index + 1;
        } else if (node.k === MenuTreeKind.PROJECT && missingIds.delete(node.id)) {
          nodes.splice(insertAt++, 0, node);
        }
      }
      return nodes;
    };
    return merge(shownTree, storedTree);
  }

  private _buildListInTreeOrder<T extends { id: string }>(options: {
    storedTree: MenuTreeTreeNode[];
    items: T[];
    itemType: MenuTreeKind.PROJECT | MenuTreeKind.TAG;
  }): T[] {
    const { storedTree, items, itemType } = options;
    const itemMap = new Map(items.map((item) => [item.id, item]));
    const usedIds = new Set<string>();
    const result: T[] = [];

    const walk = (nodes: MenuTreeTreeNode[]): void => {
      for (const node of nodes) {
        if (node.k === MenuTreeKind.FOLDER) {
          walk(node.children);
          continue;
        }

        if (node.k === itemType) {
          const item = itemMap.get(node.id);
          if (item && !usedIds.has(node.id)) {
            result.push(item);
            usedIds.add(node.id);
          }
        }
      }
    };

    walk(storedTree);

    for (const item of items) {
      if (!usedIds.has(item.id)) {
        result.push(item);
      }
    }

    return result;
  }

  private _collectFolders(
    nodes: MenuTreeTreeNode[],
  ): Array<{ id: string; name: string }> {
    const result: Array<{ id: string; name: string }> = [];
    const walk = (list: MenuTreeTreeNode[]): void => {
      list.forEach((node) => {
        if (node.k === MenuTreeKind.FOLDER) {
          result.push({ id: node.id, name: node.name });
          walk(node.children);
        }
      });
    };
    walk(nodes);
    return result;
  }

  private _insertNodeIntoFolder(
    tree: MenuTreeTreeNode[],
    node: MenuTreeTreeNode,
    parentId: string | null,
  ): MenuTreeTreeNode[] {
    const cloned = this._cloneTree(tree);
    // Append at root when no parent is given or the target folder no longer
    // exists (e.g. it was deleted on another device) — never drop the node.
    if (!parentId) {
      return [...cloned, node];
    }

    const target = this._findFolder(cloned, parentId);
    if (!target) {
      return [...cloned, node];
    }

    target.children = [...target.children, node];
    target.isExpanded = true;
    return cloned;
  }

  private _removeItemFromTree(
    tree: MenuTreeTreeNode[],
    itemId: string,
    itemKind: MenuTreeKind.PROJECT | MenuTreeKind.TAG,
  ): MenuTreeTreeNode[] {
    return tree
      .filter((node) => !(node.k === itemKind && node.id === itemId))
      .map((node) =>
        node.k === MenuTreeKind.FOLDER
          ? {
              ...node,
              children: this._removeItemFromTree(node.children, itemId, itemKind),
            }
          : node,
      );
  }

  private _cloneTree(tree: MenuTreeTreeNode[]): MenuTreeTreeNode[] {
    return tree.map((node) =>
      node.k === MenuTreeKind.FOLDER
        ? {
            k: MenuTreeKind.FOLDER,
            id: node.id,
            name: node.name,
            isExpanded: node.isExpanded,
            children: this._cloneTree(node.children),
          }
        : { ...node },
    );
  }

  private _findFolder(tree: MenuTreeTreeNode[], id: string): MenuTreeFolderNode | null {
    for (const node of tree) {
      if (node.k === MenuTreeKind.FOLDER) {
        if (node.id === id) {
          return node;
        }
        const childMatch = this._findFolder(node.children, id);
        if (childMatch) {
          return childMatch;
        }
      }
    }
    return null;
  }

  private _createFolderId(): string {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
      return crypto.randomUUID();
    }
    return `folder-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  private _createFolder(options: {
    name: string;
    parentFolderId: string | null;
    treeKind: MenuTreeKind;
  }): void {
    const trimmed = options.name.trim();
    if (!trimmed) {
      return;
    }

    const newFolder: MenuTreeFolderNode = {
      k: MenuTreeKind.FOLDER,
      id: this._createFolderId(),
      name: trimmed,
      isExpanded: true,
      children: [],
    };

    const currentTree =
      options.treeKind === MenuTreeKind.PROJECT ? this.projectTree() : this.tagTree();
    const nextTree = this._insertNodeIntoFolder(
      currentTree,
      newFolder,
      options.parentFolderId,
    );

    if (options.treeKind === MenuTreeKind.PROJECT) {
      this.setProjectTree(nextTree);
    } else {
      this.setTagTree(nextTree);
    }
  }

  addProjectToFolder(projectId: string, folderId: string | null): void {
    this.setProjectTree(
      this._placeItemInFolder(
        this.projectTree(),
        projectId,
        MenuTreeKind.PROJECT,
        folderId,
      ),
    );
  }

  /**
   * Applies all moves to one tree and persists it as a single op: each
   * `updateProjectTree` carries the whole tree, so moving projects one call at
   * a time could overwrite a concurrent reorder from another device.
   */
  moveProjectsToFolders(
    moves: ReadonlyArray<{ projectId: string; folderId: string | null }>,
  ): void {
    if (!moves.length) {
      return;
    }
    this.setProjectTree(
      moves.reduce(
        (tree, { projectId, folderId }) =>
          this._placeItemInFolder(tree, projectId, MenuTreeKind.PROJECT, folderId),
        this.projectTree(),
      ),
    );
  }

  addTagToFolder(tagId: string, folderId: string | null): void {
    this.setTagTree(
      this._placeItemInFolder(this.tagTree(), tagId, MenuTreeKind.TAG, folderId),
    );
  }

  /**
   * Move an item into a folder by rewriting the whole tree, then persist via the
   * existing `updateProjectTree`/`updateTagTree` op. Reuses the same op old
   * clients already understand (avoids a new op type) and matches how folder
   * creation and drag-reorder already persist. Removes any prior placement first
   * so `addTag`'s root insertion (or a re-add) does not duplicate the item.
   */
  private _placeItemInFolder(
    tree: MenuTreeTreeNode[],
    itemId: string,
    itemKind: MenuTreeKind.PROJECT | MenuTreeKind.TAG,
    folderId: string | null,
  ): MenuTreeTreeNode[] {
    return this._insertNodeIntoFolder(
      this._removeItemFromTree(tree, itemId, itemKind),
      { k: itemKind, id: itemId } as MenuTreeProjectNode | MenuTreeTagNode,
      folderId,
    );
  }
}

import {
  MenuTreeKind,
  MenuTreeState,
} from '../../features/menu-tree/store/menu-tree.model';
import { toPluginMenuTree } from './to-plugin-menu-tree.util';

describe('toPluginMenuTree', () => {
  it('returns empty trees when state is undefined', () => {
    expect(toPluginMenuTree(undefined)).toEqual({
      projectTree: [],
      tagTree: [],
    });
  });

  it('deep-clones nested folders, projects, and tags while preserving order', () => {
    const state: MenuTreeState = {
      projectTree: [
        {
          k: MenuTreeKind.FOLDER,
          id: 'f-1',
          name: 'Work',
          isExpanded: true,
          children: [
            { k: MenuTreeKind.PROJECT, id: 'p-2' },
            {
              k: MenuTreeKind.FOLDER,
              id: 'f-2',
              name: 'Client A',
              children: [{ k: MenuTreeKind.PROJECT, id: 'p-1' }],
            },
          ],
        },
        { k: MenuTreeKind.PROJECT, id: 'p-3' },
      ],
      tagTree: [
        {
          k: MenuTreeKind.FOLDER,
          id: 'tf-1',
          name: 'Areas',
          isExpanded: false,
          children: [{ k: MenuTreeKind.TAG, id: 't-1' }],
        },
        { k: MenuTreeKind.TAG, id: 't-2' },
      ],
    };

    const cloned = toPluginMenuTree(state);

    expect(cloned).toEqual({
      projectTree: [
        {
          k: 'f',
          id: 'f-1',
          name: 'Work',
          isExpanded: true,
          children: [
            { k: 'p', id: 'p-2' },
            {
              k: 'f',
              id: 'f-2',
              name: 'Client A',
              children: [{ k: 'p', id: 'p-1' }],
            },
          ],
        },
        { k: 'p', id: 'p-3' },
      ],
      tagTree: [
        {
          k: 'f',
          id: 'tf-1',
          name: 'Areas',
          isExpanded: false,
          children: [{ k: 't', id: 't-1' }],
        },
        { k: 't', id: 't-2' },
      ],
    });
    expect(cloned.projectTree).not.toBe(state.projectTree);
    expect(cloned.projectTree[0]).not.toBe(state.projectTree[0]);
    const rootFolder = cloned.projectTree[0];
    expect(rootFolder.k).toBe('f');
    if (rootFolder.k === 'f') {
      expect('isExpanded' in rootFolder.children[1]).toBeFalse();
    }
  });

  it('strips unexpected extra properties from leaf nodes', () => {
    const state = {
      projectTree: [{ k: MenuTreeKind.PROJECT, id: 'p-1', projectId: 'p-1' }],
      tagTree: [{ k: MenuTreeKind.TAG, id: 't-1', tagId: 't-1' }],
    } as unknown as MenuTreeState;

    expect(toPluginMenuTree(state)).toEqual({
      projectTree: [{ k: 'p', id: 'p-1' }],
      tagTree: [{ k: 't', id: 't-1' }],
    });
  });
});

import { PluginMenuTreeNode, PluginMenuTreeState } from '@super-productivity/plugin-api';
import {
  MenuTreeKind,
  MenuTreeState,
  MenuTreeTreeNode,
} from '../../features/menu-tree/store/menu-tree.model';

const cloneMenuTreeNodes = (
  nodes: readonly MenuTreeTreeNode[] | undefined,
): PluginMenuTreeNode[] => {
  if (!Array.isArray(nodes)) {
    return [];
  }

  const result: PluginMenuTreeNode[] = [];
  for (const node of nodes) {
    if (!node) continue;
    if (node.k === MenuTreeKind.FOLDER) {
      result.push({
        k: 'f',
        id: node.id,
        name: node.name,
        ...(node.isExpanded !== undefined ? { isExpanded: node.isExpanded } : {}),
        children: cloneMenuTreeNodes(node.children),
      });
    } else if (node.k === MenuTreeKind.PROJECT) {
      result.push({ k: 'p', id: node.id });
    } else if (node.k === MenuTreeKind.TAG) {
      result.push({ k: 't', id: node.id });
    }
  }
  return result;
};

/**
 * Deep-clones the store's menu tree into plain, plugin-safe nodes so plugins
 * cannot mutate NgRx state and only receive the documented contract fields.
 */
export const toPluginMenuTree = (
  state: MenuTreeState | undefined,
): PluginMenuTreeState => ({
  projectTree: cloneMenuTreeNodes(state?.projectTree),
  tagTree: cloneMenuTreeNodes(state?.tagTree),
});

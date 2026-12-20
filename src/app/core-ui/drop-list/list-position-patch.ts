import { CdkDropList } from '@angular/cdk/drag-drop';
import { Log } from '../../core/log';

type FindSiblingFn = (item: unknown, x: number, y: number) => unknown;

interface DropListRefLike {
  _container: Element;
  _domRect?: DOMRect;
  _siblings: readonly DropListRefLike[];
  _getSiblingContainerFromPosition: FindSiblingFn;
  isDragging: () => boolean;
}

/**
 * Makes CDK look for task lists where they are now. CDK measures a connected list
 * (`DropListRef._domRect`) only at drag start and when the item changes lists, and
 * only if the list's `enterPredicate` passes at that moment. Task lists sit inside
 * the rows of other task lists, so they also shift whenever one of those rows makes
 * room for the item. A list with an outdated position never takes the item, however
 * long the pointer stays on it.
 *
 * CDK asks the list a drag started in for the list under the pointer, once per
 * pointer move; measure right before that. Not whenever `_domRect` is read: the
 * last read decides whether a drop counts, after the rows have moved back. CDK
 * keeps the list that holds the item up to date itself, also while it scrolls.
 *
 * `beforeLookup` runs first: CDK also looks again when a list scrolled under a
 * pointer that stays put.
 *
 * CDK-internals dependency (validated against @angular/cdk 22.3.2): the members of
 * `DropListRefLike`. Re-verify on a CDK upgrade.
 */
export const applyListPositionPatch = (
  dropList: CdkDropList,
  beforeLookup: () => void,
): void => {
  const ref = (dropList as unknown as { _dropListRef?: DropListRefLike })._dropListRef;
  // From the prototype, so a list that registers again isn't patched twice.
  const findSibling: FindSiblingFn | undefined =
    ref && Object.getPrototypeOf(ref)._getSiblingContainerFromPosition;
  if (!ref || !findSibling) {
    Log.log('[drop-list] list position patch skipped — CDK internals changed');
    return;
  }
  ref._getSiblingContainerFromPosition = (item, x, y) => {
    beforeLookup();
    for (const list of [ref, ...ref._siblings]) {
      if (!list.isDragging()) {
        list._domRect = list._container.getBoundingClientRect();
      }
    }
    return findSibling.call(ref, item, x, y);
  };
};

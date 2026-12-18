import {
  createNestIndexBuilder,
  filterOutNestedRows,
  getDisplayChildren,
  getNestTarget,
  getStoredAnchorForDisplayedOrder,
  isHiddenAsDone,
  NestLinkTask,
  nestedChildrenOf,
} from './nested-task';

type T = NestLinkTask;

const tree = (...tasks: T[]): Record<string, T> =>
  Object.fromEntries(tasks.map((task) => [task.id, task]));

describe('nested-task', () => {
  describe('getNestTarget', () => {
    it('honors a link to a sibling subtask', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['M', 'G'] },
        { id: 'M', parentId: 'R' },
        { id: 'G', parentId: 'R', nestedUnderId: 'M' },
      );
      expect(getNestTarget(e['G'], e)).toBe('M');
      expect(getNestTarget(e['M'], e)).toBeNull();
    });

    it('is inert for null, undefined and empty values', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['M', 'A', 'B', 'C'] },
        { id: 'M', parentId: 'R' },
        { id: 'A', parentId: 'R', nestedUnderId: null },
        { id: 'B', parentId: 'R' },
        { id: 'C', parentId: 'R', nestedUnderId: '' },
      );
      expect(getNestTarget(e['A'], e)).toBeNull();
      expect(getNestTarget(e['B'], e)).toBeNull();
      expect(getNestTarget(e['C'], e)).toBeNull();
    });

    it('is inert when the target is missing (deleted or archived)', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['G'] },
        { id: 'G', parentId: 'R', nestedUnderId: 'M' },
      );
      expect(getNestTarget(e['G'], e)).toBeNull();
    });

    it('is inert when it points at itself', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['G'] },
        { id: 'G', parentId: 'R', nestedUnderId: 'G' },
      );
      expect(getNestTarget(e['G'], e)).toBeNull();
    });

    it('is inert when the target moved to another parent', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['G'] },
        { id: 'R2', subTaskIds: ['M'] },
        { id: 'M', parentId: 'R2' },
        { id: 'G', parentId: 'R', nestedUnderId: 'M' },
      );
      expect(getNestTarget(e['G'], e)).toBeNull();
    });

    it('is inert when the target was converted to a main task', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['G'] },
        { id: 'M' },
        { id: 'G', parentId: 'R', nestedUnderId: 'M' },
      );
      expect(getNestTarget(e['G'], e)).toBeNull();
    });

    it('is inert on a top-level task, even pointing at another top-level task', () => {
      const e = tree({ id: 'A', nestedUnderId: 'B' }, { id: 'B' });
      expect(getNestTarget(e['A'], e)).toBeNull();
    });

    it('leaves a chain flat where it would exceed three levels', () => {
      // A -> B -> C: B has a candidate link, so A shows flat; B shows under C.
      const e = tree(
        { id: 'R', subTaskIds: ['C', 'B', 'A'] },
        { id: 'C', parentId: 'R' },
        { id: 'B', parentId: 'R', nestedUnderId: 'C' },
        { id: 'A', parentId: 'R', nestedUnderId: 'B' },
      );
      expect(getNestTarget(e['B'], e)).toBe('C');
      expect(getNestTarget(e['A'], e)).toBeNull();
    });

    it('leaves both tasks of a cycle flat', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['A', 'B'] },
        { id: 'A', parentId: 'R', nestedUnderId: 'B' },
        { id: 'B', parentId: 'R', nestedUnderId: 'A' },
      );
      expect(getNestTarget(e['A'], e)).toBeNull();
      expect(getNestTarget(e['B'], e)).toBeNull();
    });

    it('leaves all three tasks of a three-task cycle flat', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['A', 'B', 'C'] },
        { id: 'A', parentId: 'R', nestedUnderId: 'B' },
        { id: 'B', parentId: 'R', nestedUnderId: 'C' },
        { id: 'C', parentId: 'R', nestedUnderId: 'A' },
      );
      expect(getNestTarget(e['A'], e)).toBeNull();
      expect(getNestTarget(e['B'], e)).toBeNull();
      expect(getNestTarget(e['C'], e)).toBeNull();
    });

    it('honors a link whose target only has an inert link of its own value', () => {
      // M's own link points at a missing task: not a candidate, so G stays nested.
      const e = tree(
        { id: 'R', subTaskIds: ['M', 'G'] },
        { id: 'M', parentId: 'R', nestedUnderId: 'gone' },
        { id: 'G', parentId: 'R', nestedUnderId: 'M' },
      );
      expect(getNestTarget(e['G'], e)).toBe('M');
    });
  });

  describe('nestedChildrenOf', () => {
    it('returns honored children in stored order, skipping interleaved siblings', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['G2', 'M', 'X', 'G1', 'Y'] },
        { id: 'M', parentId: 'R' },
        { id: 'X', parentId: 'R' },
        { id: 'Y', parentId: 'R', nestedUnderId: 'X' },
        { id: 'G1', parentId: 'R', nestedUnderId: 'M' },
        { id: 'G2', parentId: 'R', nestedUnderId: 'M' },
      );
      expect(nestedChildrenOf('M', e).map((t) => t.id)).toEqual(['G2', 'G1']);
      expect(nestedChildrenOf('X', e).map((t) => t.id)).toEqual(['Y']);
      expect(nestedChildrenOf('R', e)).toEqual([]);
      expect(nestedChildrenOf('missing', e)).toEqual([]);
    });
  });

  describe('filterOutNestedRows', () => {
    const targetById = { G: 'M' };

    it('drops a nested child whose middle task is in scope', () => {
      const rows = [{ id: 'M' }, { id: 'X' }, { id: 'G' }];
      expect(filterOutNestedRows(rows, targetById).map((r) => r.id)).toEqual(['M', 'X']);
    });

    it('keeps a nested child whose middle task is not in scope', () => {
      const rows = [{ id: 'X' }, { id: 'G' }];
      // Same array, so a list without a visible change doesn't re-render.
      expect(filterOutNestedRows(rows, targetById)).toBe(rows);
    });

    it('checks the given scope, not only the rows', () => {
      const rows = [{ id: 'G' }];
      expect(filterOutNestedRows(rows, targetById, [{ id: 'M' }, ...rows])).toEqual([]);
    });

    it('returns the same array when no row is nested', () => {
      const rows = [{ id: 'A' }, { id: 'B' }];
      expect(filterOutNestedRows(rows, targetById)).toBe(rows);
    });
  });

  describe('createNestIndexBuilder', () => {
    const base = (): Record<string, T> =>
      tree(
        { id: 'R', subTaskIds: ['M', 'X', 'G1', 'G2'] },
        { id: 'M', parentId: 'R' },
        { id: 'X', parentId: 'R' },
        { id: 'G1', parentId: 'R', nestedUnderId: 'M' },
        { id: 'G2', parentId: 'R', nestedUnderId: 'M' },
      );

    it('maps children and targets', () => {
      const index = createNestIndexBuilder<T>()(base());
      expect(index.childrenById['M'].map((t) => t.id)).toEqual(['G1', 'G2']);
      expect(index.targetById).toEqual({ G1: 'M', G2: 'M' });
    });

    it('keeps identities when an unrelated task changes', () => {
      const build = createNestIndexBuilder<T>();
      const e = base();
      const first = build(e);
      const second = build({ ...e, X: { ...e['X'] } });
      expect(second).toBe(first);
    });

    it('replaces only the changed group when a nested child changes', () => {
      const build = createNestIndexBuilder<T>();
      const e = { ...base(), Y: { id: 'Y', parentId: 'R', nestedUnderId: 'X' } };
      const first = build(e);
      const second = build({ ...e, G1: { ...e['G1'] } });
      expect(second.childrenById['M']).not.toBe(first.childrenById['M']);
      expect(second.childrenById['X']).toBe(first.childrenById['X']);
      expect(second.targetById).toBe(first.targetById);
    });

    it('drops a group when its last child is un-nested', () => {
      const build = createNestIndexBuilder<T>();
      const e = base();
      build(e);
      const next = build({
        ...e,
        G1: { ...e['G1'], nestedUnderId: null },
        G2: { ...e['G2'], nestedUnderId: null },
      });
      expect(next.childrenById).toEqual({});
      expect(next.targetById).toEqual({});
    });
  });

  describe('getStoredAnchorForDisplayedOrder', () => {
    const anchor = getStoredAnchorForDisplayedOrder;

    it('puts a nested child before its new successor when siblings are scattered', () => {
      // stored [G1, M, X, G2], nested group shows [G1, G2]; G2 dragged first.
      expect(anchor('G2', ['G2', 'G1'], ['G1', 'M', 'X', 'G2'])).toBeNull();
      // stored [M, X, G1, G2]: right before G1 is after X.
      expect(anchor('G2', ['G2', 'G1'], ['M', 'X', 'G1', 'G2'])).toBe('X');
    });

    it('moves a task dropped last to the stored end', () => {
      expect(anchor('G1', ['G2', 'G1'], ['M', 'G1', 'X', 'G2'])).toBe('G2');
      expect(anchor('X', ['M', 'X'], ['X', 'M', 'G1'])).toBe('G1');
    });

    it('keeps level-2 order when nested children sit before their middle task', () => {
      // stored [G2, M, X], level-2 rows [M, X]; X dragged above M.
      expect(anchor('X', ['X', 'M'], ['G2', 'M', 'X'])).toBe('G2');
    });

    it('handles a task coming from another list (not in stored ids)', () => {
      expect(anchor('N', ['M', 'N', 'X'], ['M', 'G', 'X'])).toBe('G');
    });
  });

  describe('getDisplayChildren', () => {
    const e = tree(
      { id: 'R', subTaskIds: ['M', 'G'] },
      { id: 'M', parentId: 'R', subTaskIds: [] },
      { id: 'G', parentId: 'R', nestedUnderId: 'M', subTaskIds: [] },
    );

    it('returns stored subtasks of a top-level task', () => {
      expect(getDisplayChildren(e['R'], e).map((t) => t.id)).toEqual(['M', 'G']);
    });

    it('returns nested children of a middle task', () => {
      expect(getDisplayChildren(e['M'], e).map((t) => t.id)).toEqual(['G']);
    });

    it('returns nothing for a leaf', () => {
      expect(getDisplayChildren(e['G'], e)).toEqual([]);
    });
  });

  describe('isHiddenAsDone', () => {
    it('hides a done row without nested children', () => {
      expect(isHiddenAsDone({ isDone: true })).toBe(true);
      expect(isHiddenAsDone({ isDone: true }, [])).toBe(true);
    });

    it('keeps an open row', () => {
      expect(isHiddenAsDone({ isDone: false }, [{ isDone: true }])).toBe(false);
    });

    it('keeps a done middle task while a nested child is open', () => {
      expect(
        isHiddenAsDone({ isDone: true }, [{ isDone: true }, { isDone: false }]),
      ).toBe(false);
    });

    it('hides a done middle task once all nested children are done', () => {
      expect(isHiddenAsDone({ isDone: true }, [{ isDone: true }])).toBe(true);
    });
  });
});

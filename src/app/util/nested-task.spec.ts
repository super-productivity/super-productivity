import {
  countDisplayRows,
  createNestIndexBuilder,
  filterOutNestedRows,
  getDisplayedMove,
  getIndentTarget,
  getNestedPromotionTagIds,
  getNestTarget,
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

    it('shows a chain in the group of the task it ends at', () => {
      // A -> B -> C -> D: a later version nests deeper, or devices nest at once.
      const e = tree(
        { id: 'R', subTaskIds: ['D', 'C', 'B', 'A'] },
        { id: 'D', parentId: 'R' },
        { id: 'C', parentId: 'R', nestedUnderId: 'D' },
        { id: 'B', parentId: 'R', nestedUnderId: 'C' },
        { id: 'A', parentId: 'R', nestedUnderId: 'B' },
      );
      expect(['A', 'B', 'C', 'D'].map((id) => getNestTarget(e[id], e))).toEqual([
        'D',
        'D',
        'D',
        null,
      ]);
    });

    it('ends a chain at a link that does not count', () => {
      // B was moved to another parent, so A follows its own link no further.
      const e = tree(
        { id: 'R', subTaskIds: ['C', 'B', 'A'] },
        { id: 'R2', subTaskIds: ['X'] },
        { id: 'X', parentId: 'R2' },
        { id: 'C', parentId: 'R', nestedUnderId: 'X' },
        { id: 'B', parentId: 'R', nestedUnderId: 'C' },
        { id: 'A', parentId: 'R', nestedUnderId: 'B' },
      );
      expect(getNestTarget(e['A'], e)).toBe('C');
      expect(getNestTarget(e['B'], e)).toBe('C');
      expect(getNestTarget(e['C'], e)).toBeNull();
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

    it('leaves a task that leads into a cycle flat', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['A', 'B', 'C', 'D'] },
        { id: 'A', parentId: 'R', nestedUnderId: 'B' },
        { id: 'B', parentId: 'R', nestedUnderId: 'A' },
        { id: 'C', parentId: 'R', nestedUnderId: 'A' },
        { id: 'D', parentId: 'R', nestedUnderId: 'C' },
      );
      expect(getNestTarget(e['C'], e)).toBeNull();
      expect(getNestTarget(e['D'], e)).toBeNull();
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

  describe('getNestedPromotionTagIds', () => {
    const child = { id: 'G', parentId: 'R', nestedUnderId: 'M', tagIds: [] };
    const entities = {
      R: { id: 'R', tagIds: ['blue'] },
      M: { id: 'M', parentId: 'R', tagIds: ['red', 'blue'] },
      G: child,
    };

    it('adds only the active tag from the middle task to the stored parent tags', () => {
      expect(getNestedPromotionTagIds(child, entities, 'red')).toEqual(['blue', 'red']);
    });

    it('leaves normal inheritance in place for existing, unrelated and stale tags', () => {
      expect(getNestedPromotionTagIds(child, entities, 'blue')).toBeUndefined();
      expect(getNestedPromotionTagIds(child, entities, 'green')).toBeUndefined();
      expect(
        getNestedPromotionTagIds({ ...child, tagIds: ['own'] }, entities, 'red'),
      ).toBeUndefined();
      expect(
        getNestedPromotionTagIds({ ...child, parentId: 'S' }, entities, 'red'),
      ).toBeUndefined();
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

    it('lists a deeper task in the group, in stored order', () => {
      // D sits under G1 for a version that shows a fourth level.
      const e = {
        ...base(),
        R: { id: 'R', subTaskIds: ['M', 'X', 'G1', 'D', 'G2'] },
        D: { id: 'D', parentId: 'R', nestedUnderId: 'G1' },
      };
      const index = createNestIndexBuilder<T>()(e);
      expect(Object.keys(index.childrenById)).toEqual(['M']);
      expect(index.childrenById['M'].map((t) => t.id)).toEqual(['G1', 'D', 'G2']);
      expect(index.targetById).toEqual({ G1: 'M', D: 'M', G2: 'M' });
    });

    it('shares the stored order across groups and refreshes it after a reorder', () => {
      const build = createNestIndexBuilder<T>();
      const ids = Array.from({ length: 500 }, (_, i) => 'G' + i);
      const e = tree(
        { id: 'R', subTaskIds: ['M', 'X', ...ids] },
        { id: 'M', parentId: 'R' },
        { id: 'X', parentId: 'R' },
        ...ids.map((id, i) => ({ id, parentId: 'R', nestedUnderId: i % 2 ? 'M' : 'X' })),
      );
      const first = build(e);
      const reversed = ids.slice().reverse();
      const stored = ['M', 'X', ...reversed];
      let reads = 0;
      const second = build({
        ...e,
        R: {
          id: 'R',
          get subTaskIds(): string[] {
            reads++;
            return stored;
          },
        },
      });
      expect(second.childrenById['M'].map((t) => t.id)).toEqual(
        reversed.filter((id) => e[id].nestedUnderId === 'M'),
      );
      expect(second.targetById).toBe(first.targetById);
      expect(reads).toBe(1);
    });

    it('keeps unlisted children first and uses the first position of duplicate ids', () => {
      const e = base();
      e['R'] = { id: 'R', subTaskIds: ['M', 'G2', 'G1', 'G2'] };
      e['G3'] = { id: 'G3', parentId: 'R', nestedUnderId: 'M' };
      const index = createNestIndexBuilder<T>()(e);
      expect(index.childrenById['M'].map((t) => t.id)).toEqual(['G3', 'G2', 'G1']);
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

  describe('countDisplayRows', () => {
    const family = (done: string[]): Record<string, T & { isDone: boolean }> =>
      Object.fromEntries(
        [
          { id: 'R', subTaskIds: ['M', 'G', 'X'] },
          { id: 'M', parentId: 'R', subTaskIds: [] },
          { id: 'G', parentId: 'R', nestedUnderId: 'M', subTaskIds: [] },
          { id: 'X', parentId: 'R', subTaskIds: [] },
        ].map((task) => [task.id, { ...task, isDone: done.includes(task.id) }]),
      );
    const count = (
      id: string,
      done: string[] = [],
    ): ReturnType<typeof countDisplayRows> => {
      const e = family(done);
      return countDisplayRows(e[id], e);
    };

    it('counts the rows of a top-level task without the nested ones', () => {
      expect(count('R')).toEqual({ total: 2, hiddenAsDone: 0 });
      expect(count('R', ['X'])).toEqual({ total: 2, hiddenAsDone: 1 });
    });

    it('counts a large flat family without rereading the sibling list for every row', () => {
      const ids = Array.from({ length: 500 }, (_, i) => 'S' + i);
      let reads = 0;
      const root = {
        id: 'R',
        isDone: false,
        get subTaskIds(): string[] {
          reads++;
          return ids;
        },
      };
      const e = {
        R: root,
        ...Object.fromEntries(ids.map((id) => [id, { id, parentId: 'R', isDone: true }])),
      };
      expect(countDisplayRows(root, e)).toEqual({
        total: ids.length,
        hiddenAsDone: ids.length,
      });
      expect(reads).toBeLessThanOrEqual(2);
    });

    it('checks a stale row against its own parent for open nested children', () => {
      const e = family(['M']);
      e['R'] = { ...e['R'], subTaskIds: ['M'] };
      e['P'] = { id: 'P', isDone: false, subTaskIds: ['M', 'G'] };
      e['M'] = { ...e['M'], parentId: 'P' };
      e['G'] = { ...e['G'], parentId: 'P' };
      expect(countDisplayRows(e['R'], e)).toEqual({ total: 1, hiddenAsDone: 0 });
    });

    it('does not count a done nested child under an open middle task', () => {
      expect(count('R', ['G'])).toEqual({ total: 2, hiddenAsDone: 0 });
    });

    it('does not count a done middle task with an open nested child', () => {
      expect(count('R', ['M'])).toEqual({ total: 2, hiddenAsDone: 0 });
      expect(count('R', ['M', 'G'])).toEqual({ total: 2, hiddenAsDone: 1 });
    });

    it('counts the nested children of a middle task', () => {
      expect(count('M', ['G'])).toEqual({ total: 1, hiddenAsDone: 1 });
    });

    it('counts nothing for a leaf', () => {
      expect(count('G')).toEqual({ total: 0, hiddenAsDone: 0 });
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

  describe('getIndentTarget', () => {
    it('nests a level-2 task under the level-2 row above it', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['M', 'X'] },
        { id: 'M', parentId: 'R' },
        { id: 'X', parentId: 'R' },
      );
      expect(getIndentTarget(e['X'], e, ['M'])).toEqual({ targetId: 'M' });
    });

    it('joins the group when the row above is a nested child', () => {
      // shows M > G, X: the row above X is G, so X joins M's group.
      const e = tree(
        { id: 'R', subTaskIds: ['M', 'G', 'X'] },
        { id: 'M', parentId: 'R' },
        { id: 'G', parentId: 'R', nestedUnderId: 'M' },
        { id: 'X', parentId: 'R' },
      );
      expect(getIndentTarget(e['X'], e, ['M', 'G'])).toEqual({ targetId: 'M' });
    });

    it('takes the displayed level-2 row, not a group stored in between', () => {
      // stored [M, Y, G, X] shows M > G, Y, X: X goes under Y.
      const e = tree(
        { id: 'R', subTaskIds: ['M', 'Y', 'G', 'X'] },
        { id: 'M', parentId: 'R' },
        { id: 'Y', parentId: 'R' },
        { id: 'G', parentId: 'R', nestedUnderId: 'M' },
        { id: 'X', parentId: 'R' },
      );
      expect(getIndentTarget(e['X'], e, ['M', 'G', 'Y'])).toEqual({ targetId: 'Y' });
    });

    it('follows the listed order, not the stored one', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['M', 'Y', 'X', 'Z'] },
        { id: 'M', parentId: 'R' },
        { id: 'Y', parentId: 'R' },
        { id: 'X', parentId: 'R' },
        { id: 'Z', parentId: 'R' },
        { id: 'S', subTaskIds: [] },
      );
      expect(getIndentTarget(e['X'], e, ['Y', 'M'])).toEqual({ targetId: 'M' });
      expect(getIndentTarget(e['X'], e, ['Z'])).toEqual({ targetId: 'Z' });
      // Today can list other main tasks in between.
      expect(getIndentTarget(e['X'], e, ['M', 'S'])).toEqual({ targetId: 'M' });
    });

    it('skips a row that is not listed', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['A', 'H', 'X'] },
        { id: 'A', parentId: 'R' },
        { id: 'H', parentId: 'R' },
        { id: 'X', parentId: 'R' },
      );
      expect(getIndentTarget(e['X'], e, ['A'])).toEqual({ targetId: 'A' });
      expect(getIndentTarget(e['X'], e, ['A', 'H'])).toEqual({ targetId: 'H' });
    });

    it('refuses a top-level task', () => {
      const e = tree({ id: 'R', subTaskIds: [] });
      expect(getIndentTarget(e['R'], e, [])).toBeNull();
    });

    it('refuses the first subtask', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['X', 'M'] },
        { id: 'X', parentId: 'R' },
        { id: 'M', parentId: 'R' },
      );
      expect(getIndentTarget(e['X'], e, [])).toEqual({ refusal: 'FIRST' });
    });

    it('refuses a fourth level: a nested child, or a task with nested children', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['A', 'M', 'G'] },
        { id: 'A', parentId: 'R' },
        { id: 'M', parentId: 'R' },
        { id: 'G', parentId: 'R', nestedUnderId: 'M' },
      );
      expect(getIndentTarget(e['G'], e, ['A', 'M'])).toEqual({ refusal: 'DEPTH' });
      expect(getIndentTarget(e['M'], e, ['A'])).toEqual({ refusal: 'DEPTH' });
    });

    it('refuses when the row above has a link of its own, which would leave the new one inert', () => {
      // A and B point at each other (concurrent indents): both show flat.
      const e = tree(
        { id: 'R', subTaskIds: ['A', 'B', 'X'] },
        { id: 'A', parentId: 'R', nestedUnderId: 'B' },
        { id: 'B', parentId: 'R', nestedUnderId: 'A' },
        { id: 'X', parentId: 'R' },
      );
      expect(getIndentTarget(e['X'], e, ['A', 'B'])).toEqual({ refusal: 'DEPTH' });
    });

    it('overwrites an inert link of the task itself', () => {
      const e = tree(
        { id: 'R', subTaskIds: ['M', 'X'] },
        { id: 'M', parentId: 'R' },
        { id: 'X', parentId: 'R', nestedUnderId: 'gone' },
      );
      expect(getIndentTarget(e['X'], e, ['M'])).toEqual({ targetId: 'M' });
    });
  });

  describe('getDisplayedMove', () => {
    // stored [M, X, G1, Y, G2] shows M > (G1, G2), X, Y.
    const e = tree(
      { id: 'R', subTaskIds: ['M', 'X', 'G1', 'Y', 'G2'] },
      { id: 'M', parentId: 'R' },
      { id: 'X', parentId: 'R' },
      { id: 'G1', parentId: 'R', nestedUnderId: 'M' },
      { id: 'Y', parentId: 'R' },
      { id: 'G2', parentId: 'R', nestedUnderId: 'M' },
    );
    const displayedMove = (
      taskId: string,
      isUp: boolean,
      entities: typeof e,
      hiddenIds: string[] = [],
    ): ReturnType<typeof getDisplayedMove> =>
      getDisplayedMove(
        taskId,
        { isUp, isHidden: (id) => hiddenIds.includes(id) },
        entities,
      );
    const reorder = (
      taskId: string,
      afterTaskId: string | null,
    ): ReturnType<typeof getDisplayedMove> => ({
      kind: 'reorder',
      taskId,
      parentId: 'R',
      afterTaskId,
    });

    it('leaves families without nesting and top-level tasks to the existing path', () => {
      const flat = tree(
        { id: 'R', subTaskIds: ['A', 'B'] },
        { id: 'A', parentId: 'R' },
        { id: 'B', parentId: 'R' },
      );
      expect(displayedMove('B', true, flat)).toBeNull();
      expect(displayedMove('R', true, e)).toBeNull();
    });

    it('moves the stored parent at the edge of a family without nesting', () => {
      const flat = tree(
        { id: 'R', subTaskIds: ['A', 'B'] },
        { id: 'A', parentId: 'R' },
        { id: 'B', parentId: 'R' },
      );
      const moveR = { kind: 'moveShownUnder', shownUnderId: 'R' } as const;
      expect(displayedMove('A', true, flat)).toEqual(moveR);
      expect(displayedMove('B', false, flat)).toEqual(moveR);
    });

    it('steps over hidden rows, at each level', () => {
      // Shown: X, Y, with M hidden above them.
      expect(displayedMove('Y', true, e, ['M'])).toEqual(reorder('Y', null));
      expect(displayedMove('X', true, e, ['M'])).toEqual({
        kind: 'moveShownUnder',
        shownUnderId: 'R',
      });
      expect(displayedMove('G1', false, e, ['G2'])).toEqual({
        kind: 'moveShownUnder',
        shownUnderId: 'M',
      });
    });

    it('swaps a nested child with its displayed group neighbour', () => {
      // G2 up: group [G2, G1] -> first of its group, so first of all.
      expect(displayedMove('G2', true, e)).toEqual(reorder('G2', null));
      // G1 down: group [G2, G1] -> right after G2.
      expect(displayedMove('G1', false, e)).toEqual(reorder('G1', 'G2'));
    });

    it('swaps a level-2 row with its displayed level-2 neighbour', () => {
      // Y up: level-2 [M, Y, X] -> right after M.
      expect(displayedMove('Y', true, e)).toEqual(reorder('Y', 'M'));
      // M down: level-2 [X, M, Y] -> right after X.
      expect(displayedMove('M', false, e)).toEqual(reorder('M', 'X'));
    });

    it('moves the stored parent when a level-2 row is at the edge', () => {
      const moveR = { kind: 'moveShownUnder', shownUnderId: 'R' } as const;
      expect(displayedMove('M', true, e)).toEqual(moveR);
      expect(displayedMove('Y', false, e)).toEqual(moveR);
    });

    it('moves the middle task when a nested child is at the edge of its group', () => {
      const moveM = { kind: 'moveShownUnder', shownUnderId: 'M' } as const;
      expect(displayedMove('G2', false, e)).toEqual(moveM);
      expect(displayedMove('G1', true, e)).toEqual(moveM);
    });
  });
});

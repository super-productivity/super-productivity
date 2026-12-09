import { DEFAULT_TAG } from '../../../tag/tag.const';
import { Tag } from '../../../tag/tag.model';
import { getQuickTags } from './get-quick-tags';

const tag = (id: string, taskCount: number): Tag => ({
  ...DEFAULT_TAG,
  id,
  title: id,
  taskIds: Array.from({ length: taskCount }, (_, i) => `${id}-task-${i}`),
});

const ids = (tags: Tag[]): string[] => tags.map((t) => t.id);

describe('getQuickTags', () => {
  // listed in tree order, as the tag submenu shows them
  const work = tag('work', 5);
  const home = tag('home', 2);
  const calls = tag('calls', 1);
  const errands = tag('errands', 3);
  const waiting = tag('waiting', 1);
  const all = [work, home, calls, errands, waiting];

  it("puts the task's own tags first, in the task's order", () => {
    expect(ids(getQuickTags(all, ['waiting', 'home'], 3))).toEqual([
      'waiting',
      'home',
      'work',
    ]);
  });

  it('fills the rest with the tags on the most tasks', () => {
    expect(ids(getQuickTags(all, [], 3))).toEqual(['work', 'errands', 'home']);
  });

  it('keeps tree order between tags used equally often', () => {
    expect(ids(getQuickTags([waiting, calls], [], 2))).toEqual(['waiting', 'calls']);
  });

  it("shows only the task's own tags when it has more than fit", () => {
    expect(ids(getQuickTags(all, ['calls', 'waiting', 'home', 'work'], 3))).toEqual([
      'calls',
      'waiting',
      'home',
    ]);
  });

  it('skips task tag ids that are not in the list (e.g. the virtual Today tag)', () => {
    expect(ids(getQuickTags([calls], ['TODAY', 'calls'], 3))).toEqual(['calls']);
  });

  it('returns nothing when there are no tags', () => {
    expect(getQuickTags([], [], 3)).toEqual([]);
  });

  it('does not reorder the given list', () => {
    const input = [calls, work];
    getQuickTags(input, [], 2);
    expect(ids(input)).toEqual(['calls', 'work']);
  });
});

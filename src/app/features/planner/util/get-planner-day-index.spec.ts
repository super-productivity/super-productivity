import { getPlannerDayIndex } from './get-planner-day-index';

describe('getPlannerDayIndex', () => {
  const dayIds = ['hidden', 'a', 'b', 'c'];

  it('is first without a card above', () => {
    expect(getPlannerDayIndex(dayIds, 'b', null)).toBe(0);
  });

  it('is right after the card above, counting the tasks without a card', () => {
    expect(getPlannerDayIndex(dayIds, 'x', 'a')).toBe(2);
    expect(getPlannerDayIndex(dayIds, 'c', 'a')).toBe(2);
  });

  it('does not count the moved card itself', () => {
    expect(getPlannerDayIndex(dayIds, 'a', 'c')).toBe(3);
  });
});

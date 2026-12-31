import { calcAppliedTimeRemoval } from './calc-applied-time-removal';

describe('calcAppliedTimeRemoval', () => {
  const MIN = 60 * 1000;

  it('applies the full removal when the day holds enough', () => {
    expect(
      calcAppliedTimeRemoval({ '2026-01-02': 10 * MIN }, '2026-01-02', 2 * MIN),
    ).toBe(2 * MIN);
  });

  it('applies nothing when the removal lands on a day holding nothing', () => {
    // Session credited yesterday; the idle removal is attributed to today.
    expect(
      calcAppliedTimeRemoval({ '2026-01-01': 5 * MIN }, '2026-01-02', 2 * MIN),
    ).toBe(0);
    expect(calcAppliedTimeRemoval(undefined, '2026-01-02', 2 * MIN)).toBe(0);
    expect(calcAppliedTimeRemoval({}, '2026-01-02', 2 * MIN)).toBe(0);
  });

  it('clamps to the day balance when it holds less than requested', () => {
    expect(
      calcAppliedTimeRemoval({ '2026-01-02': 1 * MIN }, '2026-01-02', 2 * MIN),
    ).toBe(1 * MIN);
  });

  it('applies nothing for a non-positive or non-finite request', () => {
    expect(calcAppliedTimeRemoval({ '2026-01-02': 5 * MIN }, '2026-01-02', 0)).toBe(0);
    expect(
      calcAppliedTimeRemoval({ '2026-01-02': 5 * MIN }, '2026-01-02', NaN),
    ).toBe(0);
  });
});

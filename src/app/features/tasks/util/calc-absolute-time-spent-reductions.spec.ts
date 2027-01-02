import { calcAbsoluteTimeSpentReductions } from './calc-absolute-time-spent-reductions';

describe('calcAbsoluteTimeSpentReductions', () => {
  const MIN = 60 * 1000;
  const DAY1 = '2026-01-01';
  const DAY2 = '2026-01-02';

  it('reports the reduction when a day total is lowered', () => {
    // 8 pre-existing minutes plus a 5 minute session credit, edited
    // back to 8: the edit itself removed the session's 5 minutes.
    expect(
      calcAbsoluteTimeSpentReductions({ [DAY1]: 13 * MIN }, { [DAY1]: 8 * MIN }),
    ).toEqual([{ date: DAY1, appliedDurationMs: 5 * MIN }]);
  });

  it('reports a partial reduction', () => {
    expect(
      calcAbsoluteTimeSpentReductions({ [DAY1]: 13 * MIN }, { [DAY1]: 10 * MIN }),
    ).toEqual([{ date: DAY1, appliedDurationMs: 3 * MIN }]);
  });

  it('reports nothing when a day total is raised or unchanged', () => {
    expect(
      calcAbsoluteTimeSpentReductions({ [DAY1]: 13 * MIN }, { [DAY1]: 20 * MIN }),
    ).toEqual([]);
    expect(
      calcAbsoluteTimeSpentReductions({ [DAY1]: 13 * MIN }, { [DAY1]: 13 * MIN }),
    ).toEqual([]);
  });

  it('ignores unedited days carried over in the full map', () => {
    // The dialog sends every day; only the edited one went down.
    expect(
      calcAbsoluteTimeSpentReductions(
        { [DAY1]: 13 * MIN, [DAY2]: 4 * MIN },
        { [DAY1]: 8 * MIN, [DAY2]: 4 * MIN },
      ),
    ).toEqual([{ date: DAY1, appliedDurationMs: 5 * MIN }]);
  });

  it('treats a deleted day as a reduction to zero', () => {
    expect(calcAbsoluteTimeSpentReductions({ [DAY1]: 13 * MIN }, {})).toEqual([
      { date: DAY1, appliedDurationMs: 13 * MIN },
    ]);
    expect(
      calcAbsoluteTimeSpentReductions({ [DAY1]: 13 * MIN }, undefined),
    ).toEqual([{ date: DAY1, appliedDurationMs: 13 * MIN }]);
  });

  it('reports nothing without a previous total or for non-finite values', () => {
    expect(calcAbsoluteTimeSpentReductions(undefined, { [DAY1]: 8 * MIN })).toEqual(
      [],
    );
    expect(calcAbsoluteTimeSpentReductions({}, { [DAY1]: 8 * MIN })).toEqual([]);
    expect(
      calcAbsoluteTimeSpentReductions({ [DAY1]: NaN }, { [DAY1]: 8 * MIN }),
    ).toEqual([]);
    expect(
      calcAbsoluteTimeSpentReductions({ [DAY1]: 13 * MIN }, { [DAY1]: NaN }),
    ).toEqual([]);
  });
});

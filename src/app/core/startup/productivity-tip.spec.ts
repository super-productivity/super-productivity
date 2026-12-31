import {
  getProductivityTipDurationMs,
  PRODUCTIVITY_TIP_DEFAULT_DURATION_SECONDS,
  PRODUCTIVITY_TIP_MAX_DURATION_SECONDS,
  PRODUCTIVITY_TIP_MIN_DURATION_SECONDS,
} from './productivity-tip';

describe('getProductivityTipDurationMs', () => {
  it('should use the default when no duration is stored', () => {
    expect(getProductivityTipDurationMs({})).toBe(
      PRODUCTIVITY_TIP_DEFAULT_DURATION_SECONDS * 1000,
    );
  });

  it('should use the stored seconds when auto-close is on or unset', () => {
    expect(getProductivityTipDurationMs({ productivityTipDurationSeconds: 30 })).toBe(
      30000,
    );
    expect(
      getProductivityTipDurationMs({
        isAutoCloseProductivityTip: true,
        productivityTipDurationSeconds: 30,
      }),
    ).toBe(30000);
  });

  it('should keep the tip open until dismissed when auto-close is off', () => {
    expect(
      getProductivityTipDurationMs({
        isAutoCloseProductivityTip: false,
        productivityTipDurationSeconds: 30,
      }),
    ).toBe(0);
  });

  it('should clamp and sanitize stored durations', () => {
    expect(getProductivityTipDurationMs({ productivityTipDurationSeconds: 0 })).toBe(
      PRODUCTIVITY_TIP_MIN_DURATION_SECONDS * 1000,
    );
    expect(getProductivityTipDurationMs({ productivityTipDurationSeconds: -5 })).toBe(
      PRODUCTIVITY_TIP_MIN_DURATION_SECONDS * 1000,
    );
    expect(
      getProductivityTipDurationMs({
        productivityTipDurationSeconds: PRODUCTIVITY_TIP_MAX_DURATION_SECONDS + 1,
      }),
    ).toBe(PRODUCTIVITY_TIP_MAX_DURATION_SECONDS * 1000);
    expect(getProductivityTipDurationMs({ productivityTipDurationSeconds: NaN })).toBe(
      PRODUCTIVITY_TIP_DEFAULT_DURATION_SECONDS * 1000,
    );
  });
});

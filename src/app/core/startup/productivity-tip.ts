export const PRODUCTIVITY_TIP_DEFAULT_DURATION_SECONDS = 16;
export const PRODUCTIVITY_TIP_MIN_DURATION_SECONDS = 1;
export const PRODUCTIVITY_TIP_MAX_DURATION_SECONDS = 3600;

export interface ProductivityTipTimingConfig {
  isAutoCloseProductivityTip?: boolean;
  productivityTipDurationSeconds?: number;
}

/** 0 means the tip stays open until dismissed. */
export const getProductivityTipDurationMs = (
  cfg: ProductivityTipTimingConfig,
): number => {
  if (cfg.isAutoCloseProductivityTip === false) {
    return 0;
  }
  const seconds = cfg.productivityTipDurationSeconds;
  const normalizedSeconds =
    typeof seconds === 'number' && Number.isFinite(seconds)
      ? Math.min(
          PRODUCTIVITY_TIP_MAX_DURATION_SECONDS,
          Math.max(PRODUCTIVITY_TIP_MIN_DURATION_SECONDS, seconds),
        )
      : PRODUCTIVITY_TIP_DEFAULT_DURATION_SECONDS;
  return Math.round(normalizedSeconds * 1000);
};

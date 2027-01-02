import {
  PRODUCTIVITY_TIP_DEFAULT_DURATION_SECONDS,
  PRODUCTIVITY_TIP_MAX_DURATION_SECONDS,
  PRODUCTIVITY_TIP_MIN_DURATION_SECONDS,
} from '../../../core/startup/productivity-tip';
import { LimitedFormlyFieldConfig, MiscConfig } from '../global-config.model';
import { MISC_SETTINGS_FORM_CFG } from './misc-settings-form.const';

describe('MISC_SETTINGS_FORM_CFG productivity tip timing', () => {
  const getField = (
    key: keyof MiscConfig,
  ): LimitedFormlyFieldConfig<MiscConfig> | undefined =>
    MISC_SETTINGS_FORM_CFG.items!.find((item) => item.key === key);

  it('should only show the auto-close switch when the longer tip is enabled', () => {
    const field = getField('isAutoCloseProductivityTip');
    const hide = field?.hideExpression as (m: MiscConfig) => boolean;

    expect(field?.type).toBe('checkbox');
    expect(field?.defaultValue).toBe(true);
    expect(hide({ isShowProductivityTipLonger: false } as MiscConfig)).toBe(true);
    expect(hide({ isShowProductivityTipLonger: true } as MiscConfig)).toBe(false);
  });

  it('should hide the seconds field when the tip is off or kept open', () => {
    const field = getField('productivityTipDurationSeconds');
    const hide = field?.hideExpression as (m: MiscConfig) => boolean;

    expect(field?.type).toBe('input');
    expect(field?.defaultValue).toBe(PRODUCTIVITY_TIP_DEFAULT_DURATION_SECONDS);
    expect(field?.resetOnHide).toBe(false);
    expect(field?.templateOptions).toEqual(
      jasmine.objectContaining({
        type: 'number',
        min: PRODUCTIVITY_TIP_MIN_DURATION_SECONDS,
        max: PRODUCTIVITY_TIP_MAX_DURATION_SECONDS,
        required: true,
      }),
    );
    expect(hide({ isShowProductivityTipLonger: false } as MiscConfig)).toBe(true);
    expect(
      hide({
        isShowProductivityTipLonger: true,
        isAutoCloseProductivityTip: false,
      } as MiscConfig),
    ).toBe(true);
    expect(
      hide({
        isShowProductivityTipLonger: true,
        isAutoCloseProductivityTip: true,
      } as MiscConfig),
    ).toBe(false);
    expect(hide({ isShowProductivityTipLonger: true } as MiscConfig)).toBe(false);
  });
});

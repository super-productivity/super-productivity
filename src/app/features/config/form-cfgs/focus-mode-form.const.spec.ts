import { FOCUS_MODE_FORM_CFG } from './focus-mode-form.const';
import { FormlyFieldConfig } from '@ngx-formly/core';

describe('FOCUS_MODE_FORM_CFG', () => {
  it('should keep focusModeSoundVolume while hidden (resetOnHide:false)', () => {
    const field = FOCUS_MODE_FORM_CFG.items!.find(
      (item) => item.key === 'focusModeSoundVolume',
    );
    expect(field?.hideExpression).toBeDefined();
    expect(field?.resetOnHide).toBe(false);
  });

  it('should show preparationDuration only when isShowPreparation is on with min 1 and max 60', () => {
    const advancedGroup = FOCUS_MODE_FORM_CFG.items!.find(
      (item) => item.type === 'collapsible',
    );
    const fields = advancedGroup?.fieldGroup ?? [];
    const showIndex = fields.findIndex(
      (item: FormlyFieldConfig) => item.key === 'isShowPreparation',
    );
    const durationField = fields[showIndex + 1];

    expect(showIndex).toBeGreaterThanOrEqual(0);
    expect(durationField?.key).toBe('preparationDuration');
    expect(durationField?.type).toBe('input');
    expect(durationField?.hideExpression).toBe('!model.isShowPreparation');
    expect(durationField?.resetOnHide).toBe(false);
    expect(durationField?.templateOptions?.type).toBe('number');
    expect(durationField?.templateOptions?.min).toBe(1);
    expect(durationField?.templateOptions?.max).toBe(60);
    expect(durationField?.templateOptions?.step).toBe(1);
    expect(durationField?.expressionProperties?.['templateOptions.required']).toBe(
      'model.isShowPreparation',
    );
  });
});

import { FOCUS_MODE_FORM_CFG } from './focus-mode-form.const';

describe('FOCUS_MODE_FORM_CFG', () => {
  it('should keep focusModeSoundVolume while hidden (resetOnHide:false)', () => {
    const field = FOCUS_MODE_FORM_CFG.items!.find(
      (item) => item.key === 'focusModeSoundVolume',
    );
    expect(field?.hideExpression).toBeDefined();
    expect(field?.resetOnHide).toBe(false);
  });

  it('should keep isAutoStartOnFocusOpen while hidden behind the criterion (resetOnHide:false)', () => {
    const field = FOCUS_MODE_FORM_CFG.items!.find(
      (item) => item.key === 'isAutoStartOnFocusOpen',
    );
    expect(field?.hideExpression).toContain('autoSelectNextTask');
    expect(field?.resetOnHide).toBe(false);
  });
});

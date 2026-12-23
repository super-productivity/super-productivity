import { FOCUS_MODE_FORM_CFG } from './focus-mode-form.const';

describe('FOCUS_MODE_FORM_CFG', () => {
  it('should enable reminder alerts during focus mode by default', () => {
    const taskRemindersField = FOCUS_MODE_FORM_CFG.items!.find(
      (item) => item.key === 'isShowTaskRemindersInFocusMode',
    );
    const voiceReminderField = FOCUS_MODE_FORM_CFG.items!.find(
      (item) => item.key === 'isEnableVoiceReminderInFocusMode',
    );

    expect(taskRemindersField?.defaultValue).toBe(true);
    expect(voiceReminderField?.defaultValue).toBe(true);
  });

  it('should keep focusModeSoundVolume while hidden (resetOnHide:false)', () => {
    const field = FOCUS_MODE_FORM_CFG.items!.find(
      (item) => item.key === 'focusModeSoundVolume',
    );
    expect(field?.hideExpression).toBeDefined();
    expect(field?.resetOnHide).toBe(false);
  });
});

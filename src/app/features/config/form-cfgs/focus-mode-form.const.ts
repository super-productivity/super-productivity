import { DOCS_URL } from '../../../app.constants';
import { ConfigFormSection, FocusModeConfig } from '../global-config.model';
import { T } from '../../../t.const';

export const FOCUS_MODE_FORM_CFG: ConfigFormSection<FocusModeConfig> = {
  title: T.GCF.FOCUS_MODE.TITLE,
  key: 'focusMode',
  help: T.GCF.FOCUS_MODE.HELP,
  docsUrl: `${DOCS_URL}explanation/timers-and-focus-mode/`,
  items: [
    {
      key: 'autoStartFocusOnPlay',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.FOCUS_MODE.L_AUTO_START_FOCUS_ON_PLAY,
      },
    },
    {
      key: 'autoSelectNextTask',
      type: 'select',
      templateOptions: {
        label: T.GCF.FOCUS_MODE.L_AUTO_SELECT_NEXT_TASK,
        options: [
          { label: T.GCF.FOCUS_MODE.AUTO_SELECT_TASK_OFF, value: 'off' },
          { label: T.GCF.FOCUS_MODE.AUTO_SELECT_TASK_BY_DUE_TIME, value: 'byDueTime' },
          { label: T.GCF.FOCUS_MODE.AUTO_SELECT_TASK_BY_PRIORITY, value: 'byPriority' },
        ],
      },
    },
    {
      key: 'isAutoStartOnFocusOpen',
      type: 'checkbox',
      hideExpression: "!model.autoSelectNextTask || model.autoSelectNextTask === 'off'",
      // keep the choice when switching the criterion off and on again
      resetOnHide: false,
      templateOptions: {
        label: T.GCF.FOCUS_MODE.L_AUTO_START_ON_FOCUS_OPEN,
      },
    },
    {
      key: 'focusModeSound',
      type: 'select',
      templateOptions: {
        label: T.GCF.FOCUS_MODE.L_FOCUS_MODE_SOUND,
        options: [
          { label: T.GCF.FOCUS_MODE.FOCUS_MODE_SOUND_OFF, value: 'off' },
          { label: T.GCF.FOCUS_MODE.FOCUS_MODE_SOUND_TICK, value: 'tick' },
          { label: T.GCF.FOCUS_MODE.FOCUS_MODE_SOUND_WHITE_NOISE, value: 'whiteNoise' },
        ],
      },
    },
    {
      key: 'focusModeSoundVolume',
      type: 'slider',
      hideExpression: "!model.focusModeSound || model.focusModeSound === 'off'",
      // keep the chosen volume when the sound is switched off and on again
      resetOnHide: false,
      templateOptions: {
        type: 'number',
        min: 0,
        max: 100,
        label: T.GCF.FOCUS_MODE.L_FOCUS_MODE_SOUND_VOLUME,
      },
    },
    {
      type: 'collapsible',
      props: { label: T.G.ADVANCED_CFG },
      fieldGroup: [
        {
          key: 'isPauseTrackingDuringBreak',
          type: 'checkbox',
          templateOptions: {
            label: T.GCF.FOCUS_MODE.L_PAUSE_TRACKING_DURING_BREAK,
          },
        },
        {
          key: 'isShowPreparation',
          type: 'checkbox',
          templateOptions: {
            label: T.GCF.FOCUS_MODE.L_SHOW_PREPARATION_SCREEN,
          },
        },
        {
          key: 'isManualBreakStart',
          type: 'checkbox',
          templateOptions: {
            label: T.GCF.FOCUS_MODE.L_MANUAL_BREAK_START,
          },
        },
      ],
    },
  ],
};

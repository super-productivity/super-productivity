import {
  ConfigFormSection,
  LimitedFormlyFieldConfig,
  MiscConfig,
} from '../global-config.model';
import { T } from '../../../t.const';
import { IS_ELECTRON, IS_GNOME_WAYLAND } from '../../../app.constants';
import { isValidSplitTime } from '../../../util/is-valid-split-time';
import { isUpdateCheckPossible } from '../../../core/update-check/is-update-check-possible.util';
import { LOGIN_ITEM_CHANNELS } from '../../../../../electron/shared-with-frontend/get-dist-channel';
import {
  PRODUCTIVITY_TIP_DEFAULT_DURATION_SECONDS,
  PRODUCTIVITY_TIP_MAX_DURATION_SECONDS,
  PRODUCTIVITY_TIP_MIN_DURATION_SECONDS,
} from '../../../core/startup/productivity-tip';

const distChannel = window.ea?.getDistChannel?.();

export const MISC_SETTINGS_FORM_CFG: ConfigFormSection<MiscConfig> = {
  title: T.GCF.MISC.TITLE,
  key: 'misc',
  help: T.GCF.MISC.HELP,
  items: [
    {
      key: 'isHideNavTaskCount',
      type: 'checkbox',
      templateOptions: { label: T.GCF.MISC.IS_HIDE_NAV_TASK_COUNT },
    },
    ...(IS_ELECTRON
      ? ([
          {
            key: 'isShowDueTaskBadge',
            type: 'checkbox',
            templateOptions: { label: T.GCF.MISC.IS_SHOW_DUE_TASK_BADGE },
          },
        ] as LimitedFormlyFieldConfig<MiscConfig>[])
      : []),
    ...((IS_ELECTRON
      ? [
          {
            key: 'isConfirmBeforeExitWithoutFinishDay',
            type: 'checkbox',
            templateOptions: {
              label: T.GCF.MISC.IS_CONFIRM_BEFORE_EXIT_WITHOUT_FINISH_DAY,
            },
          },
        ]
      : [
          {
            key: 'isConfirmBeforeExit',
            type: 'checkbox',
            templateOptions: {
              label: T.GCF.MISC.IS_CONFIRM_BEFORE_EXIT,
            },
          },
        ]) as LimitedFormlyFieldConfig<MiscConfig>[]),
    {
      key: 'isMinimizeToTray',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.MISC.IS_MINIMIZE_TO_TRAY,
      },
    },
    ...((distChannel && LOGIN_ITEM_CHANNELS.includes(distChannel)
      ? [
          {
            // Keyless: this device's OS login item, read and written over IPC,
            // never in the synced misc config.
            type: 'login-item-setting',
          },
        ]
      : []) as LimitedFormlyFieldConfig<MiscConfig>[]),
    ...((IS_ELECTRON
      ? [
          {
            // Keyless: the switch and the token are owned by the Electron main
            // process and live on this device only, never in the synced misc
            // config — a synced switch started the API on every desktop.
            type: 'local-rest-api-settings',
          },
          {
            // Keyless for the same reason: device-local, owned by main.
            type: 'assistant-access-settings',
          },
        ]
      : []) as LimitedFormlyFieldConfig<MiscConfig>[]),
    // Hidden on channels that self-update (store/snap builds); the value still
    // syncs like the rest of misc config, it just has no effect there.
    ...((isUpdateCheckPossible()
      ? [
          {
            key: 'isCheckForUpdates',
            type: 'checkbox',
            // Display-only seed for the paths where the key can still be absent
            // (pre-hydration initial state, partial section updates) — hydration
            // itself per-key-merges DEFAULT_GLOBAL_CONFIG.misc in the reducer.
            // UpdateCheckService treats missing as ON, so the checkbox must show
            // checked. Same pattern + #7891 residual as isUseCustomWindowTitleBar.
            defaultValue: true,
            templateOptions: {
              label: T.GCF.MISC.IS_CHECK_FOR_UPDATES,
              description: T.GCF.MISC.IS_CHECK_FOR_UPDATES_HINT,
            },
          },
        ]
      : []) as LimitedFormlyFieldConfig<MiscConfig>[]),
    {
      key: 'startOfNextDayTime',
      type: 'time',
      defaultValue: '00:00',
      templateOptions: {
        required: true,
        label: T.GCF.MISC.START_OF_NEXT_DAY,
        description: T.GCF.MISC.START_OF_NEXT_DAY_HINT,
      },
      // Guard against a corrupt/legacy stored value (e.g. from an import): a
      // truthy-but-invalid time would otherwise display blank yet pass silently.
      // Mirrors the work-time fields in schedule-form.const.ts.
      validators: {
        validTimeString: (c: { value: string | undefined }) => isValidSplitTime(c.value),
      },
    },
    {
      key: 'isDisableAnimations',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.MISC.IS_DISABLE_ANIMATIONS,
      },
    },
    {
      key: 'isVerticalActionBar',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.MISC.IS_VERTICAL_ACTION_BAR,
        description: T.GCF.MISC.IS_VERTICAL_ACTION_BAR_HINT,
      },
    },
    {
      key: 'isDisableCelebration',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.MISC.IS_DISABLE_CELEBRATION,
      },
    },
    {
      key: 'isShowProductivityTipLonger',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.MISC.IS_SHOW_TIP_LONGER,
      },
    },
    {
      key: 'isAutoCloseProductivityTip',
      type: 'checkbox',
      defaultValue: true,
      hideExpression: (m: MiscConfig) => !m.isShowProductivityTipLonger,
      templateOptions: {
        label: T.GCF.MISC.IS_AUTO_CLOSE_PRODUCTIVITY_TIP,
        description: T.GCF.MISC.IS_AUTO_CLOSE_PRODUCTIVITY_TIP_HINT,
      },
    },
    {
      key: 'productivityTipDurationSeconds',
      type: 'input',
      defaultValue: PRODUCTIVITY_TIP_DEFAULT_DURATION_SECONDS,
      hideExpression: (m: MiscConfig) =>
        !m.isShowProductivityTipLonger || m.isAutoCloseProductivityTip === false,
      // keep the chosen duration when auto-close is switched off and on again
      resetOnHide: false,
      templateOptions: {
        type: 'number',
        min: PRODUCTIVITY_TIP_MIN_DURATION_SECONDS,
        max: PRODUCTIVITY_TIP_MAX_DURATION_SECONDS,
        required: true,
        label: T.GCF.MISC.PRODUCTIVITY_TIP_DURATION_SECONDS,
      },
    },
    {
      key: 'isTrayShowCurrentCountdown',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.MISC.IS_TRAY_SHOW_CURRENT_COUNTDOWN,
      },
    },
    ...((IS_ELECTRON && !IS_GNOME_WAYLAND
      ? [
          {
            key: 'isUseCustomWindowTitleBar',
            type: 'checkbox',
            // Display-only default: seed the checkbox so it reflects the actual
            // window state on a fresh install (the custom title bar is on by
            // default here -- this field is hidden only on GNOME+Wayland, where the
            // main process force-disables it, see the enclosing guard). formly seeds
            // the control without an initial modelChange, so nothing is persisted on load.
            // KNOWN RESIDUAL (#7891): saving any *other* Misc setting emits the
            // whole model and persists this seeded value too. We accept that over a
            // persisted DEFAULT_GLOBAL_CONFIG default, which would be pushed to
            // Electron on *every* launch and override a legacy `isUseObsidianStyleHeader`
            // choice. So a pre-2025-12 user who had disabled the old
            // header may see it re-enabled after editing Misc settings (reversible here).
            defaultValue: true,
            templateOptions: {
              label: T.GCF.MISC.IS_USE_CUSTOM_WINDOW_TITLE_BAR,
              description: T.GCF.MISC.IS_USE_CUSTOM_WINDOW_TITLE_BAR_HINT,
            },
          },
        ]
      : []) as LimitedFormlyFieldConfig<MiscConfig>[]),
    {
      key: 'defaultStartPage',
      type: 'start-page-select',
      defaultValue: 0,
      templateOptions: {
        label: T.GCF.MISC.DEFAULT_START_PAGE,
      },
    },
  ],
};

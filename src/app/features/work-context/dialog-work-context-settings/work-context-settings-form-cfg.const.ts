import { FormlyFieldConfig } from '@ngx-formly/core';
import { T } from '../../../t.const';
import { WORK_CONTEXT_THEME_CONFIG_FORM_CONFIG } from '../work-context.const';
import { WorkContextThemeCfg } from '../work-context.model';
import { FormlyAppearanceRowComponent } from './formly-appearance-row.component';

// Color, background photos, dim and blur live in the Appearance picker.
const ADVANCED_COLOR_KEYS: (keyof WorkContextThemeCfg)[] = [
  'isAutoContrast',
  'huePrimary',
  'hueAccent',
  'hueWarn',
  'isDisableBackgroundTint',
];

const themeField = (key: keyof WorkContextThemeCfg): FormlyFieldConfig => {
  const field = WORK_CONTEXT_THEME_CONFIG_FORM_CONFIG.items!.find((f) => f.key === key);
  if (!field) {
    throw new Error(`Missing theme form field ${key}`);
  }
  return field;
};

export const buildWorkContextSettingsFormCfg = (
  isProject: boolean,
  openAppearance: () => void,
): FormlyFieldConfig[] => [
  {
    key: 'title',
    type: 'input',
    templateOptions: {
      required: true,
      label: isProject ? T.F.PROJECT.FORM_BASIC.L_TITLE : T.F.TAG.FORM_BASIC.L_TITLE,
    },
  },
  {
    key: 'icon',
    type: 'icon',
    templateOptions: {
      label: T.F.TAG.FORM_BASIC.L_ICON,
      description: T.G.ICON_INP_DESCRIPTION,
    },
  },
  ...(isProject
    ? [
        {
          key: 'isEnableBacklog',
          type: 'checkbox',
          templateOptions: {
            label: T.F.PROJECT.FORM_BASIC.L_ENABLE_BACKLOG,
          },
        },
      ]
    : []),
  {
    type: FormlyAppearanceRowComponent,
    props: { onClick: openAppearance },
  },
  {
    key: 'theme',
    fieldGroup: [
      {
        type: 'collapsible',
        props: { label: T.F.PROJECT.FORM_THEME.ADVANCED_COLORS },
        fieldGroup: [
          // #12306: `.formly-row` only lays out side by side from 600px up,
          // which stacked the 36px color swatches one per line on phones.
          {
            fieldGroupClassName: 'formly-row-always',
            fieldGroup: [themeField('accent'), themeField('warn')],
          },
          ...ADVANCED_COLOR_KEYS.map(themeField),
        ],
      },
    ],
  },
];

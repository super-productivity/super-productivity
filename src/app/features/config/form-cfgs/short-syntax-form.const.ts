import { DOCS_URL } from '../../../app.constants';
import { T } from '../../../t.const';
import { ConfigFormSection, ShortSyntaxConfig } from '../global-config.model';

export const SHORT_SYNTAX_FORM_CFG: ConfigFormSection<ShortSyntaxConfig> = {
  title: T.GCF.SHORT_SYNTAX.TITLE,
  key: 'shortSyntax',
  help: T.GCF.SHORT_SYNTAX.HELP,
  docsUrl: `${DOCS_URL}reference/short-syntax/`,
  items: [
    {
      key: 'isEnableProject',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.SHORT_SYNTAX.IS_ENABLE_PROJECT,
      },
    },
    {
      key: 'isEnableTag',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.SHORT_SYNTAX.IS_ENABLE_TAG,
      },
    },
    {
      key: 'isEnableSubTask',
      type: 'checkbox',
      defaultValue: false,
      templateOptions: {
        label: T.GCF.SHORT_SYNTAX.IS_ENABLE_SUB_TASK,
      },
    },
    {
      key: 'isEnableDue',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.SHORT_SYNTAX.IS_ENABLE_DUE,
      },
    },
    {
      key: 'isEnableDeadline',
      type: 'checkbox',
      templateOptions: {
        label: T.GCF.SHORT_SYNTAX.IS_ENABLE_DEADLINE,
      },
    },
    {
      key: 'isEnablePriority',
      type: 'checkbox',
      // Display-only seed for paths where the key can still be absent —
      // hydration itself per-key-merges DEFAULT_GLOBAL_CONFIG.shortSyntax in
      // the reducer. shortSyntax() treats missing as ON, so show it checked.
      defaultValue: true,
      templateOptions: {
        label: T.GCF.SHORT_SYNTAX.IS_ENABLE_PRIORITY,
      },
    },
    {
      key: 'urlBehavior',
      type: 'select',
      templateOptions: {
        label: T.GCF.SHORT_SYNTAX.URL_BEHAVIOR_LABEL,
        options: [
          {
            label: T.GCF.SHORT_SYNTAX.URL_BEHAVIOR_KEEP,
            value: 'keep',
          },
          {
            label: T.GCF.SHORT_SYNTAX.URL_BEHAVIOR_EXTRACT,
            value: 'extract',
          },
          {
            label: T.GCF.SHORT_SYNTAX.URL_BEHAVIOR_KEEP_AND_ATTACH,
            value: 'keep-and-attach',
          },
        ],
      },
    },
  ],
};

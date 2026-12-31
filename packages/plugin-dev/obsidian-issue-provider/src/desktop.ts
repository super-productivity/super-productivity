import type { PluginAPI as PluginAPIType } from '@super-productivity/plugin-api';
import { t } from '../../issue-provider-kit';
import { RunScript } from './vault';

declare const PluginAPI: Required<Pick<PluginAPIType, 'executeNodeScript'>>;

export const runOnDesktop: RunScript = async (script, args) => {
  const answer = await PluginAPI.executeNodeScript({ script, args });
  if (answer.success) {
    return answer.result;
  }
  const { error, executionTime } = answer;
  const text = typeof error === 'string' ? error : error?.message;
  if (executionTime === undefined) {
    // The script didn't run: the app's own words, e.g. that only the desktop app can.
    throw new Error(text);
  }
  // This can have the path of a note, and the app writes errors into its log.
  console.error('[obsidian-issue-provider]', text);
  throw new Error(t('ERROR.NO_ACCESS'));
};

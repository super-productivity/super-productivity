import { TaskCopy } from '../../features/tasks/task.model';
import { parseTimeSpentChanges } from '../../features/tasks/short-syntax';
import { DEFAULT_GLOBAL_CONFIG } from '../../features/config/default-global-config.const';
import { ShortSyntaxConfig } from '../../features/config/global-config.model';

/**
 * Mirrors MarkdownPasteService._parseTimeProps: respects the user's
 * shortSyntax.isEnableDue config, returns the cleaned title and any parsed
 * time fields. Time is parsed synchronously so `timeEstimate` is set on
 * creation; the rest of the short syntax is applied by `ShortSyntaxEffects`
 * on `addSubTask` unless `isIgnoreShortSyntax` is set (same as
 * `MarkdownPasteService`). A plugin that asks to keep the title verbatim skips
 * the time parsing too.
 */
export const parsePluginSubTaskTitle = (
  originalTitle: string,
  shortSyntaxCfg: ShortSyntaxConfig | undefined,
  isIgnoreShortSyntax: boolean,
  todayStr: string,
): { title: string; timeProps: Partial<TaskCopy> } => {
  const cfg = shortSyntaxCfg ?? DEFAULT_GLOBAL_CONFIG.shortSyntax;
  if (isIgnoreShortSyntax || !cfg.isEnableDue) {
    return { title: originalTitle, timeProps: {} };
  }
  const { title: cleanedTitle, ...timeProps } = parseTimeSpentChanges(
    { title: originalTitle },
    todayStr,
  );
  return { title: cleanedTitle ?? originalTitle, timeProps };
};

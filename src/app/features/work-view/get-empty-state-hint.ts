import { T } from '../../t.const';
import { INBOX_PROJECT } from '../project/project.const';
import { TODAY_TAG } from '../tag/tag.const';
import { WorkContextType } from '../work-context/work-context.model';

/** Today, the Inbox, projects and tags share a view but need different empty-list hints. */
export const getEmptyStateHint = (ctx: { id: string; type: WorkContextType }): string => {
  if (ctx.id === TODAY_TAG.id) {
    return T.WW.EMPTY_TODAY_HINT;
  }
  if (ctx.id === INBOX_PROJECT.id) {
    return T.WW.EMPTY_HINT_INBOX;
  }
  return ctx.type === WorkContextType.PROJECT
    ? T.WW.EMPTY_HINT_PROJECT
    : T.WW.EMPTY_HINT_TAG;
};

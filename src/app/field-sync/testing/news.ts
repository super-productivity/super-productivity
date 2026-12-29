import { liveStateOf, showNews } from '../field-sync-state';
import { LiveState } from '../field-sync.db';

/** What the store gets when another device changed something: the state as it is there. */
export const newsFromElsewhere = (
  state: object,

  change: (
    live: Record<keyof LiveState, any>,
  ) => Partial<Record<keyof LiveState, unknown>>,
): ReturnType<typeof showNews> => {
  const live = liveStateOf(state as Parameters<typeof liveStateOf>[0]);
  const was = {
    ...live,
    globalConfig: live.globalConfig ?? {},
  } as unknown as LiveState;
  const news = showNews(was, { ...was, ...change(was) } as LiveState);
  return { ...news, news: { ...live, ...change(live) } as LiveState };
};

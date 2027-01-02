export const isSchedulePageUrl = (url: string): boolean =>
  /^\/schedule(?:[/?#]|$)/.test(url);

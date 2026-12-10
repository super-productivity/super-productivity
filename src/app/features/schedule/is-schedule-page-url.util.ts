/** Whether a router URL is the Schedule page (any of its views). */
export const isSchedulePageUrl = (url: string): boolean =>
  /^\/schedule(?:[/?#]|$)/.test(url);

export const msLeftToday = (now: number): number =>
  new Date(now).setHours(24, 0, 0, 0) - now;

/**
 * Opened copies are large, so only a few exist at a time, and each account waits for itself. Who
 * waits here holds no database connection.
 *
 * shortcut: in this process only, like the other limits of the connector (one instance).
 */
const MAX_OPEN = 2;
const MAX_WAITING_EACH = 10;

const lines = new Map<number, { last: Promise<unknown>; count: number }>();
const waiting: (() => void)[] = [];
let isOpen = 0;

export class BusyError extends Error {}

export const inTurn = async <T>(userId: number, work: () => Promise<T>): Promise<T> => {
  const line = lines.get(userId) ?? { last: Promise.resolve(), count: 0 };
  if (line.count >= MAX_WAITING_EACH) throw new BusyError();
  line.count++;
  lines.set(userId, line);
  const run = line.last.then(async () => {
    if (isOpen >= MAX_OPEN) await new Promise<void>((next) => waiting.push(next));
    else isOpen++;
    try {
      return await work();
    } finally {
      // Hands its place on, or gives it back.
      const next = waiting.shift();
      if (next) next();
      else isOpen--;
    }
  });
  line.last = run.catch(() => undefined);
  try {
    return await run;
  } finally {
    if (--line.count === 0) lines.delete(userId);
  }
};

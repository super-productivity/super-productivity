type TaskCursor = [created: number, id: string];
export const MAX_TASK_CURSOR_LENGTH = 2048;

export const encodeTaskCursor = (key: TaskCursor): string =>
  Buffer.from(JSON.stringify(key), 'utf8').toString('base64url');

export const decodeTaskCursor = (value: unknown): TaskCursor | undefined => {
  if (
    typeof value !== 'string' ||
    value.length > MAX_TASK_CURSOR_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  ) {
    return undefined;
  }
  try {
    const key: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      Array.isArray(key) &&
      key.length === 2 &&
      typeof key[0] === 'number' &&
      Number.isFinite(key[0]) &&
      typeof key[1] === 'string' &&
      key[1].length
    ) {
      return [key[0], key[1]];
    }
  } catch {
    // Invalid encoding or JSON.
  }
  return undefined;
};

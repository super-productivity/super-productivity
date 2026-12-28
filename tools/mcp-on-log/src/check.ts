/** Taken over from the connector with the copy (packages/super-sync-server/src/connector). */
type Schema = Record<string, unknown>;

const hasOwn = (o: unknown, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, key);

/** The first thing that is wrong with the arguments, so that it isn't found out only in the app. */
export const whatIsWrong = (
  value: unknown,
  schema: Schema,
  at = 'arguments',
): string | undefined => {
  if (schema['enum'])
    return (schema['enum'] as unknown[]).includes(value)
      ? undefined
      : `${at} must be one of ${(schema['enum'] as string[]).join(', ')}`;
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const kinds = [schema['type']].flat() as string[];
  if (!kinds.includes(kind)) return `${at} must be ${kinds.join(' or ')}`;
  if (kind === 'number') {
    const n = value as number;
    if (!Number.isFinite(n)) return `${at} must be a number`;
    if (n < ((schema['minimum'] as number) ?? -Infinity)) return `${at} is too small`;
    if (n > ((schema['maximum'] as number) ?? Infinity)) return `${at} is too large`;
  }
  if (kind === 'string') {
    if ((value as string).length > ((schema['maxLength'] as number) ?? Infinity))
      return `${at} is too long`;
    if (
      schema['format'] === 'date' &&
      new Date(`${value as string}T12:00:00Z`).toJSON()?.slice(0, 10) !== value
    )
      return `${at} must be a day as YYYY-MM-DD`;
  }
  if (kind === 'array') {
    const list = value as unknown[];
    if (
      list.length < ((schema['minItems'] as number) ?? 0) ||
      list.length > ((schema['maxItems'] as number) ?? 1000)
    )
      return `${at}: between 1 and 100 entries`;
    for (const [i, x] of list.entries()) {
      const wrong = whatIsWrong(x, schema['items'] as Schema, `${at}[${i}]`);
      if (wrong) return wrong;
    }
  }
  if (kind === 'object' && schema['properties']) {
    const known = schema['properties'] as Record<string, Schema>;
    for (const key of (schema['required'] as string[]) ?? [])
      if (!hasOwn(value as object, key)) return `${at}.${key} is missing`;
    for (const [key, x] of Object.entries(value as object)) {
      if (!hasOwn(known, key)) return `${at}.${key} is unknown`;
      const wrong = whatIsWrong(x, known[key], `${at}.${key}`);
      if (wrong) return wrong;
    }
  }
  return undefined;
};

// Raw HTML tags the note sanitizer keeps and the browser loads on render.
// Table parts load their `background` attribute, which the sanitizer allows.
const AUTOLOAD_TAG =
  /<(?=\/?(?:img|picture|source|video|audio|track|image|input|table|thead|tbody|tfoot|tr|td|th)\b)/gi;

/**
 * Anyone who can steer an assistant (a web page it reads, a leaked token, the
 * server) writes these notes. A remote image would load the moment the task
 * is opened, telling the sender the user's IP and that it was read. Markdown
 * images become plain links; media tags are shown as text.
 */
export const neutralizeAutoloadMedia = (notes: string): string =>
  // `!+`: dropping one `!` of `!![` would leave a working `![`.
  notes.replace(/!+\[/g, '[').replace(AUTOLOAD_TAG, '&lt;');

/**
 * Titles are plain text, but some places of the app show them as HTML. With a blank behind it, `<`
 * starts no tag anywhere, and the title still reads the same.
 */
export const neutralizeTitle = (title: string): string => title.replace(/<(?=\S)/g, '< ');

// ---------------------------------------------------------------- the lock

import { readFile } from 'node:fs/promises';
import path from 'node:path';

const KEYS = [
  'CONFIRM_TITLE',
  'CONFIRM_DETAIL',
  'CANCEL',
  'SAVE_AND_RESTART',
  'PREPARATION_FAILED_TITLE',
  'PREPARATION_FAILED_DETAIL',
  'OK',
  'RECOVERY_TITLE',
  'RECOVERY_DETAIL',
  'RESTART_APP',
  'EXIT',
] as const;
export type DesktopUpdateMessages = Record<(typeof KEYS)[number], string>;

const nativeSection = (value: unknown): Record<string, unknown> => {
  for (const key of ['APP', 'UPDATE_CHECK', 'NATIVE']) {
    if (!value || typeof value !== 'object') return {};
    value = (value as Record<string, unknown>)[key];
  }
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
};

export const parseDesktopUpdateMessages = (
  english: unknown,
  localized?: unknown,
): DesktopUpdateMessages => {
  const fallback = nativeSection(english);
  const translated = nativeSection(localized);
  return Object.fromEntries(
    KEYS.map((key) => {
      const value = typeof translated[key] === 'string' ? translated[key] : fallback[key];
      if (typeof value !== 'string' || !value.trim())
        throw new Error('UPDATE_MESSAGES_UNAVAILABLE');
      return [key, value];
    }),
  ) as DesktopUpdateMessages;
};

/** Read packaged translation assets, never renderer-provided dialog contents. */
export const loadDesktopUpdateMessages = async (
  locale: string,
): Promise<DesktopUpdateMessages> => {
  const directory = path.join(__dirname, '../.tmp/angular-dist/browser/assets/i18n');
  const read = async (name: string): Promise<unknown> =>
    JSON.parse(await readFile(path.join(directory, `${name}.json`), 'utf8')) as unknown;
  const english = await read('en');
  if (/^[a-z]{2,3}(?:[-_][a-zA-Z]{2,4})?$/.test(locale)) {
    for (const candidate of [locale.replace('-', '_'), locale.split(/[-_]/)[0]]) {
      try {
        return parseDesktopUpdateMessages(english, await read(candidate));
      } catch {
        /* English fallback for missing/invalid translations. */
      }
    }
  }
  return parseDesktopUpdateMessages(english);
};

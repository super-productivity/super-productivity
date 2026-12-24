import * as path from 'path';

/**
 * Argument rules shared by the operator scripts in scripts/. Kept here so they
 * are unit-tested: a script that reads the wrong account acts on the wrong
 * person's data or access.
 */

/**
 * A user id only for plain digits. Number() also parses '1e0', '0x1' or ' 1',
 * and an id must never be read out of something else, such as an account name.
 */
export const parseUserIdArg = (arg: string | undefined): number | null =>
  arg !== undefined && /^\d+$/.test(arg) && Number(arg) > 0 ? Number(arg) : null;

/**
 * Entries of the data directory that belong to the server or the operator,
 * never to one user: `legal/` holds the operator's terms.html.
 */
export const RESERVED_DATA_DIR_ENTRIES = [
  'database.sqlite',
  'storage',
  'super-productivity',
  'legal',
];

/**
 * Old file-based storage was named after the email. Only an email target can
 * have such a directory, and never one whose name is reserved: an account name
 * (servers without SMTP) or an address like storage@… must not reach
 * `<dataDir>/storage`.
 */
export const legacyUserDirs = (dataDir: string, target: string): string[] => {
  if (!target.includes('@')) return [];
  const names = [target, target.split('@')[0]].filter(
    (name) =>
      name.length > 0 &&
      name !== '.' &&
      name !== '..' &&
      path.basename(name) === name &&
      !RESERVED_DATA_DIR_ENTRIES.includes(name),
  );
  return [...new Set(names)].flatMap((name) => [
    path.join(dataDir, name),
    path.join(dataDir, 'super-productivity', name),
  ]);
};

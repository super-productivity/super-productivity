import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { legacyUserDirs, parseUserIdArg } from '../src/util/operator-scripts';

describe('operator script arguments', () => {
  it('reads a user id only from plain digits', () => {
    expect(parseUserIdArg('1')).toBe(1);
    expect(parseUserIdArg('42')).toBe(42);
    // Number() parses all of these; an account name must never become an id.
    for (const arg of ['1e0', '0x1', '0b1', '0o1', ' 1', '1.0', '-1', '0', '', 'owner']) {
      expect(parseUserIdArg(arg)).toBeNull();
    }
    expect(parseUserIdArg(undefined)).toBeNull();
  });

  it('never points legacy user directories at server or operator directories', () => {
    const dataDir = '/data';
    for (const target of ['storage', 'legal', 'owner', '..', 'super-productivity']) {
      expect(legacyUserDirs(dataDir, target)).toEqual([]);
    }
    for (const target of ['storage@x.test', 'legal@x.test', '..@x.test']) {
      const dirs = legacyUserDirs(dataDir, target);
      for (const reserved of ['storage', 'legal', 'super-productivity']) {
        expect(dirs).not.toContain(path.join(dataDir, reserved));
      }
      expect(dirs.every((dir) => path.dirname(dir) !== '/')).toBe(true);
    }
    expect(legacyUserDirs(dataDir, 'me@x.test')).toEqual([
      path.join(dataDir, 'me@x.test'),
      path.join(dataDir, 'super-productivity', 'me@x.test'),
      path.join(dataDir, 'me'),
      path.join(dataDir, 'super-productivity', 'me'),
    ]);
    // A path separator never escapes the data directory.
    expect(legacyUserDirs(dataDir, 'a/b@x.test')).toEqual([]);
  });
});

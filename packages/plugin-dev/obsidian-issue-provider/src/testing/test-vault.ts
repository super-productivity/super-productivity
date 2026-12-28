import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Clock, MINUTE } from './clock';
import { writeFile } from './run-script';

export interface TestVault {
  root: string;
  /** Someone changes a note. Then a minute passes. */
  write: (file: string, content: string) => void;
  /** Someone changes a note and may go on typing: no time passes. */
  writeNow: (file: string, content: string) => void;
  read: (file: string) => string;
  /** The note with `%%ID%%` for each ID that the plugin made. */
  show: (file: string) => string;
  delete: (file: string) => void;
  /** Removes the whole vault. */
  cleanUp: () => void;
}

export const createTestVault = (clock: Clock): TestVault => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'Vault ')));
  const writeNow = (file: string, content: string): void => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFile(path.join(root, file), content);
  };
  const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');
  fs.mkdirSync(path.join(root, '.obsidian'));
  return {
    root,
    writeNow,
    write: (file, content) => {
      writeNow(file, content);
      clock.advance(MINUTE);
    },
    read,
    show: (file) => read(file).replace(/%%sp-\w{8}%%/g, '%%ID%%'),
    delete: (file) => fs.rmSync(path.join(root, file)),
    cleanUp: () => fs.rmSync(root, { recursive: true, force: true }),
  };
};

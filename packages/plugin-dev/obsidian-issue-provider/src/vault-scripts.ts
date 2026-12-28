/**
 * Scripts that the desktop app runs for the plugin. They get `args` and may use `fs`,
 * `path` and `os`. The app can't react to anything while one runs, so those that go
 * through a whole vault stop after `budgetMs`; the rest is done by the next call.
 */

/**
 * args: [folder]. Finds the vault that the folder belongs to, and its settings files.
 * `problem` says why the folder can't be used on this computer.
 */
export const OPEN_VAULT = String.raw`
const fs = require('fs');
const path = require('path');
const start = path.resolve(require('os').homedir(), args[0]);
try {
  if (!fs.statSync(start).isDirectory()) return { problem: 'missing' };
} catch (error) {
  return { problem: 'missing' };
}
try {
  fs.accessSync(start, fs.constants.W_OK);
} catch (error) {
  return { problem: 'readOnly' };
}
const isVault = (dir) => fs.existsSync(path.join(dir, '.obsidian'));
let root = start;
while (!isVault(root) && path.dirname(root) !== root) root = path.dirname(root);
if (!isVault(root)) return { problem: 'noVault' };
const readSettings = (name) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, '.obsidian', name), 'utf8'));
  } catch (error) {
    // Most of these files are only there once a setting was changed.
    return null;
  }
};
return {
  problem: null,
  root,
  name: path.basename(root),
  folder: path.relative(root, start).split(path.sep).join('/'),
  files: {
    app: readSettings('app.json'),
    plugins: readSettings('community-plugins.json'),
    tasks: readSettings('plugins/obsidian-tasks-plugin/data.json'),
    templates: readSettings('templates.json'),
    dailyNotes: readSettings('daily-notes.json'),
    templater: readSettings('plugins/templater-obsidian/data.json'),
  },
};
`;

/**
 * args: [root, folders, budgetMs]. Lists the notes in the folders and below as
 * [path, time of the last change], and returns the folders that are still to be done.
 */
export const LIST_NOTES = String.raw`
const fs = require('fs');
const path = require('path');
const [root, folders, budgetMs] = args;
const end = Date.now() + budgetMs;
const notes = [];
const rest = [...folders];
do {
  const folder = rest.pop();
  let entries = [];
  try {
    entries = fs.readdirSync(path.join(root, folder), { withFileTypes: true });
  } catch (error) {
    // Deleted a moment ago, or not ours to read: there are no tasks to find.
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const name = folder ? folder + '/' + entry.name : entry.name;
    if (entry.isDirectory()) rest.push(name);
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    try {
      notes.push([name, fs.statSync(path.join(root, name)).mtimeMs]);
    } catch (error) {
      // Deleted a moment ago.
    }
  }
} while (rest.length && Date.now() < end);
return { notes, folders: rest };
`;

/**
 * args: [root, notes, tag, budgetMs]. Reads the first of the notes, as many as there is
 * time for. The content is null if there is no task with the tag, or if the file isn't
 * UTF-8: writing it back would break it.
 */
export const READ_NOTES = String.raw`
const fs = require('fs');
const path = require('path');
const [root, notes, tag, budgetMs] = args;
const end = Date.now() + budgetMs;
const results = [];
const isWanted = (content) =>
  /^[\s>]*(?:[-*+]|\d+[.)]) +\[.\]/mu.test(content) &&
  content.toLowerCase().includes(tag) &&
  !content.includes('\uFFFD');
do {
  const file = path.join(root, notes[results.length]);
  try {
    // The time first: a change right after it is then found by the next look.
    const mtime = fs.statSync(file).mtimeMs;
    const content = fs.readFileSync(file, 'utf8');
    results.push({ mtime, content: isWanted(content) ? content : null });
  } catch (error) {
    results.push(null);
  }
} while (results.length < notes.length && Date.now() < end);
return results;
`;

/**
 * args: [{ root, note, before, after, ownMtime, quietMs }]. Writes a note and returns the
 * time of the change; null if it isn't what was read any more, or if someone else changed
 * it less than quietMs ago and may still be typing. The file is written in place, like
 * Obsidian does: a new file would lose its creation date.
 */
export const WRITE_NOTE = String.raw`
const fs = require('fs');
const [{ root, note, before, after, ownMtime, quietMs }] = args;
const file = require('path').join(root, note);
const { mtimeMs } = fs.statSync(file);
const isInUse = mtimeMs !== ownMtime && Math.abs(Date.now() - mtimeMs) < quietMs;
if (isInUse || fs.readFileSync(file, 'utf8') !== before) return null;
try {
  fs.writeFileSync(file, after);
} catch (error) {
  // Such as a full disk: the rest of the note must not get lost.
  fs.writeFileSync(file, before);
  throw error;
}
return fs.statSync(file).mtimeMs;
`;

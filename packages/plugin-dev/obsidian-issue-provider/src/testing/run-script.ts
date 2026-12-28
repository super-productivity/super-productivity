import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';

// From electron/plugin-node-executor.ts: a script that matches gets a process of its own,
// which takes much longer.
const NEEDS_OWN_PROCESS =
  /require\s*\(\s*['"`](?!fs|path|os)[^'"]+['"`]\s*\)|child_process|exec|spawn|eval|Function|process\.exit/;

/** Writes a file at the time that the clock of the test shows. */
export const writeFile = (file: string, content: string): void => {
  fs.writeFileSync(file, content);
  fs.utimesSync(file, Date.now() / 1000, Date.now() / 1000);
};

/**
 * Runs a script like the desktop app does (`executeDirectly` in the file above).
 * `disk` replaces functions of `fs`, for a disk that fails.
 */
export const runScript = async (
  script: string,
  args: unknown[],
  disk: Record<string, unknown> = {},
): Promise<unknown> => {
  if (NEEDS_OWN_PROCESS.test(script)) {
    throw new Error('The desktop app would not run this script directly');
  }
  const modules: Record<string, unknown> = {
    fs: { ...fs, writeFileSync: writeFile, ...disk },
    os,
    path,
  };
  const sandbox = {
    require: (name: string) => modules[name],
    console,
    JSON,
    Date,
    args: structuredClone(args),
    __result: undefined,
  };
  await vm.runInContext(
    `(async function() {
      const result = await (async function() {
        ${script}
      })();
      __result = result;
    })().catch(err => { throw err; });`,
    vm.createContext(sandbox),
    { timeout: 5000 },
  );
  return structuredClone(sandbox.__result);
};

interface FileScriptResult {
  success: boolean;
  content?: string | null;
  mtime?: string | null;
  isStale?: boolean;
  error?: string;
}

const runFileScript = async (
  script: string,
  args: (string | null)[],
): Promise<FileScriptResult> => {
  if (!PluginAPI.executeNodeScript) {
    throw new Error('File operations are only available in the desktop version');
  }

  const { success, result, error } = await PluginAPI.executeNodeScript({
    script,
    args,
    timeout: 5000,
  });
  const fileResult = result as FileScriptResult | undefined;
  if (!success || !fileResult?.success) {
    const scriptError = typeof error === 'string' ? error : error?.message;
    throw new Error(fileResult?.error || scriptError || 'File operation failed');
  }
  return fileResult;
};

/**
 * The content without the byte-order mark that some programs put at the start of a file.
 * @returns null if the file doesn't exist
 */
export const readTasksFile = async (filePath: string): Promise<string | null> => {
  const { content } = await runFileScript(
    `
      const fs = require('fs');
      const path = require('path');

      try {
        const absolutePath = path.resolve(args[0]);
        const content = fs.readFileSync(absolutePath, 'utf8');
        return { success: true, content };
      } catch (error) {
        if (error.code === 'ENOENT') {
          return { success: true, content: null };
        }
        return { success: false, error: error.message };
      }
    `,
    [filePath],
  );
  return content?.replace(/^\uFEFF/, '') ?? null;
};

/**
 * Write the file, but only if it still contains `expectedContent` (null: doesn't exist),
 * because it can be saved in another program at any time.
 * @returns whether it was written
 */
export const writeTasksFile = async (
  filePath: string,
  content: string,
  expectedContent: string | null,
): Promise<boolean> => {
  const { isStale } = await runFileScript(
    `
      const fs = require('fs');
      const path = require('path');

      const readFile = (absolutePath) => {
        try {
          return fs.readFileSync(absolutePath, 'utf8');
        } catch (error) {
          if (error.code === 'ENOENT') {
            return null;
          }
          throw error;
        }
      };

      try {
        const absolutePath = path.resolve(args[0]);
        const current = readFile(absolutePath);
        const byteOrderMark = current && current[0] === '\\uFEFF' ? '\\uFEFF' : '';
        if ((current && current.slice(byteOrderMark.length)) !== args[2]) {
          return { success: true, isStale: true };
        }
        fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
        fs.writeFileSync(absolutePath, byteOrderMark + args[1], 'utf8');
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    `,
    [filePath, content, expectedContent],
  );
  return !isStale;
};

/** @returns null if the file doesn't exist */
export const getFileStats = async (filePath: string): Promise<{ mtime: Date } | null> => {
  const { mtime } = await runFileScript(
    `
      const fs = require('fs');
      const path = require('path');

      try {
        const absolutePath = path.resolve(args[0]);
        const stats = fs.statSync(absolutePath);
        return { success: true, mtime: stats.mtime.toISOString() };
      } catch (error) {
        if (error.code === 'ENOENT') {
          return { success: true, mtime: null };
        }
        return { success: false, error: error.message };
      }
    `,
    [filePath],
  );
  return mtime ? { mtime: new Date(mtime) } : null;
};

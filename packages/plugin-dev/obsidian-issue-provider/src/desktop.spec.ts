import { afterEach, describe, expect, it, vi } from 'vitest';
import { runOnDesktop } from './desktop';

const setUp = (result: unknown): ReturnType<typeof vi.fn> => {
  const executeNodeScript = vi.fn().mockResolvedValue(result);
  vi.stubGlobal('PluginAPI', { executeNodeScript, translate: (key: string) => key });
  return executeNodeScript;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('runOnDesktop', () => {
  it('returns what the script returns', async () => {
    const executeNodeScript = setUp({ success: true, result: 7, executionTime: 1 });
    expect(await runOnDesktop('return args[0] + 4;', [3])).toBe(7);
    expect(executeNodeScript).toHaveBeenCalledWith({
      script: 'return args[0] + 4;',
      args: [3],
    });
  });

  it('passes on what the app says when it does not run the script', async () => {
    setUp({ success: false, error: 'Only available in the desktop app' });
    await expect(runOnDesktop('', [])).rejects.toThrow(
      'Only available in the desktop app',
    );
  });

  // The app writes errors into its log, which people attach to bug reports.
  it.each([
    "Error: EACCES: permission denied, open '/home/me/Secret plan.md'",
    { code: 'SCRIPT_ERROR', message: "EACCES: open '/home/me/Secret plan.md'" },
  ])('keeps the name of a note out of the error', async (error) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setUp({ success: false, error, executionTime: 2 });
    await expect(runOnDesktop('', [])).rejects.toThrow(/^ERROR\.NO_ACCESS$/);
    expect(log).toHaveBeenCalledWith(
      '[obsidian-issue-provider]',
      expect.stringContaining('Secret plan.md'),
    );
  });
});

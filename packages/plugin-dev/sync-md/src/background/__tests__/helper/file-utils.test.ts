import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readTasksFile, writeTasksFile, getFileStats } from '../../helper/file-utils';

// Mock the global PluginAPI
const mockExecuteNodeScript = jest.fn();
(global as any).PluginAPI = {
  executeNodeScript: mockExecuteNodeScript,
};

describe('file-utils', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('readTasksFile', () => {
    it('should read tasks.md file', async () => {
      mockExecuteNodeScript.mockResolvedValue({
        success: true,
        result: { success: true, content: '# Tasks content' },
      });

      const content = await readTasksFile('/test/dir');

      expect(mockExecuteNodeScript).toHaveBeenCalledWith({
        script: expect.stringContaining('fs.readFileSync'),
        args: ['/test/dir'],
        timeout: 5000,
      });
      expect(content).toBe('# Tasks content');
    });

    it('should return null if file does not exist', async () => {
      mockExecuteNodeScript.mockResolvedValue({
        success: true,
        result: { success: true, content: null },
      });

      const content = await readTasksFile('/test/dir');

      expect(content).toBeNull();
    });

    it('should throw other errors', async () => {
      mockExecuteNodeScript.mockResolvedValue({
        success: true,
        result: { success: false, error: 'Permission denied' },
      });

      await expect(readTasksFile('/test/dir')).rejects.toThrow('Permission denied');
    });
  });

  describe('writeTasksFile', () => {
    it('should write content to tasks.md', async () => {
      mockExecuteNodeScript.mockResolvedValue({
        success: true,
        result: { success: true },
      });

      const isWritten = await writeTasksFile(
        '/test/dir',
        '# New content',
        '# Old content',
      );

      expect(mockExecuteNodeScript).toHaveBeenCalledWith({
        script: expect.stringContaining('fs.writeFileSync'),
        args: ['/test/dir', '# New content', '# Old content'],
        timeout: 5000,
      });
      expect(isWritten).toBe(true);
    });
  });

  describe('getFileStats', () => {
    it('should return file modification time', async () => {
      const mtime = new Date('2024-01-01');
      mockExecuteNodeScript.mockResolvedValue({
        success: true,
        result: { success: true, mtime: mtime.toISOString() },
      });

      const stats = await getFileStats('/test/dir');

      expect(stats).toEqual({ mtime });
    });

    it('should return null if file does not exist', async () => {
      mockExecuteNodeScript.mockResolvedValue({
        success: true,
        result: { success: true, mtime: null },
      });

      const stats = await getFileStats('/test/dir');

      expect(stats).toBeNull();
    });
  });

  describe('with real files', () => {
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-md-'));
      mockExecuteNodeScript.mockImplementation(async ({ script, args }) => ({
        success: true,
        result: new Function('require', 'args', script)(require, args),
      }));
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true });
    });

    it('should create the folder of a new file', async () => {
      const filePath = path.join(dir, 'new', 'nested', 'tasks.md');

      expect(await writeTasksFile(filePath, '# Tasks', null)).toBe(true);

      expect(await readTasksFile(filePath)).toBe('# Tasks');
    });

    it('should not overwrite what another program saved in the meantime', async () => {
      const filePath = path.join(dir, 'tasks.md');
      fs.writeFileSync(filePath, 'saved in the editor');

      expect(await writeTasksFile(filePath, 'new', 'read before')).toBe(false);
      expect(await writeTasksFile(filePath, 'new', null)).toBe(false);

      expect(fs.readFileSync(filePath, 'utf8')).toBe('saved in the editor');
    });

    it('should leave a byte-order mark at the start of the file', async () => {
      const filePath = path.join(dir, 'tasks.md');
      fs.writeFileSync(filePath, '\uFEFF- [ ] Order tiles');

      expect(await readTasksFile(filePath)).toBe('- [ ] Order tiles');
      expect(await writeTasksFile(filePath, '- [x] Tiles', '- [ ] Order tiles')).toBe(
        true,
      );

      expect(fs.readFileSync(filePath, 'utf8')).toBe('\uFEFF- [x] Tiles');
    });

    it('should not bring back a file that was removed in the meantime', async () => {
      const filePath = path.join(dir, 'tasks.md');

      expect(await writeTasksFile(filePath, 'new', 'read before')).toBe(false);

      expect(fs.existsSync(filePath)).toBe(false);
    });
  });
});

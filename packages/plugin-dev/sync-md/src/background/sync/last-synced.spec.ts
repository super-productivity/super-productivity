import { loadLastSynced, saveLastSynced } from './last-synced';

const config = { filePath: '/notes/House.md', projectId: 'house' };

const loadAfterRestart = async (): Promise<string | null> => {
  jest.resetModules();
  const restarted = await import('./last-synced');
  return restarted.loadLastSynced(config);
};

describe('the last synced note', () => {
  beforeEach(() => {
    localStorage.clear();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('is remembered', () => {
    expect(loadLastSynced(config)).toBeNull();

    saveLastSynced(config, '- [ ] Buy paint');

    expect(loadLastSynced(config)).toBe('- [ ] Buy paint');
  });

  it('is remembered for each file', () => {
    const otherConfig = { filePath: '/notes/Garden.md', projectId: 'garden' };
    saveLastSynced(config, '- [ ] Buy paint');

    saveLastSynced(otherConfig, '- [ ] Buy seeds');

    expect(loadLastSynced(otherConfig)).toBe('- [ ] Buy seeds');
    expect(loadLastSynced(config)).toBe('- [ ] Buy paint');
  });

  it('does not count any more once the file was synced with another project', () => {
    saveLastSynced(config, '- [ ] Buy paint');
    saveLastSynced({ ...config, projectId: 'garden' }, '- [ ] Buy seeds');

    // Otherwise the tasks of the first project would look like removed rows.
    expect(loadLastSynced(config)).toBeNull();
  });

  it('can be empty', () => {
    saveLastSynced(config, '');

    expect(loadLastSynced(config)).toBe('');
  });

  it.each([
    ['another file', { ...config, filePath: '/notes/Garden.md' }],
    ['another project', { ...config, projectId: 'garden' }],
  ])('is not used for %s', (_, otherConfig) => {
    saveLastSynced(config, '- [ ] Buy paint');

    expect(loadLastSynced(otherConfig)).toBeNull();
  });

  it('counts as unknown when it cannot be read', () => {
    saveLastSynced(config, '- [ ] Buy paint');
    const key = localStorage.key(0)!;
    localStorage.setItem(key, localStorage.getItem(key)!.slice(0, -5));

    expect(loadLastSynced(config)).toBeNull();
  });

  it('is remembered until the app is closed when it cannot be stored', async () => {
    saveLastSynced(config, '- [ ] Buy paint');
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    saveLastSynced(config, '- [ ] Buy paint\n- [ ] Order tiles');

    expect(loadLastSynced(config)).toBe('- [ ] Buy paint\n- [ ] Order tiles');
    // With the older one, tasks added since then would look like removed rows.
    expect(await loadAfterRestart()).toBeNull();
  });

  it('is stored again as soon as that is possible', async () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('QuotaExceededError');
    });
    saveLastSynced(config, '- [ ] Buy paint');

    saveLastSynced(config, '- [ ] Order tiles');

    expect(loadLastSynced(config)).toBe('- [ ] Order tiles');
    expect(await loadAfterRestart()).toBe('- [ ] Order tiles');
  });
});

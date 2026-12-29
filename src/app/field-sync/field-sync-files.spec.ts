import {
  DecryptError,
  PlaintextWhenEncryptionExpectedError,
  RemoteFileNotFoundAPIError,
  SyncDataCorruptedError,
  UploadRevToMatchMismatchAPIError,
} from '../op-log/core/errors/sync-errors';
import { FileSyncProvider } from '../op-log/sync-providers/provider.interface';
import { SyncProviderId } from '../op-log/sync-providers/provider.const';
import { Clock, LocalStore, SyncOptions, syncSteps } from './core/kernel';
import { FieldFiles, MAIN_FILE } from './field-sync-files';

/** A folder in memory. With `isBlind` it takes every write, as some WebDAV servers do. */
class Folder {
  files = new Map<string, { text: string; rev: string }>();
  isBlind = false;
  private _n = 0;
  provider(id = SyncProviderId.WebDAV): FileSyncProvider<SyncProviderId> {
    return {
      id,
      getFileRev: async (name: string) => this._get(name),
      downloadFile: async (name: string) => ({
        rev: this._get(name).rev,
        dataStr: this._get(name).text,
      }),
      uploadFile: async (
        name: string,
        text: string,
        rev: string | null,
        isForce: boolean,
      ) => {
        const was = this.files.get(name);
        if (!isForce && !this.isBlind && (was?.rev ?? null) !== rev)
          throw new UploadRevToMatchMismatchAPIError();
        const file = { text, rev: `${++this._n}` };
        this.files.set(name, file);
        return file;
      },
      removeFile: async (name: string) => void this.files.delete(name),
    } as unknown as FileSyncProvider<SyncProviderId>;
  }
  private _get(name: string): { text: string; rev: string } {
    const file = this.files.get(name);
    if (!file) throw new RemoteFileNotFoundAPIError(name);
    return file;
  }
  get bases(): string[] {
    return [...this.files.keys()].filter((name) => name !== MAIN_FILE);
  }
}

class Device {
  store: LocalStore;
  files: FieldFiles;
  constructor(
    folder: Folder,
    name: string,
    readonly key?: string,
  ) {
    let now = 1_800_000_000_000;
    this.store = new LocalStore(new Clock(name, () => ++now));
    this.files = new FieldFiles({
      provider: folder.provider(),
      isEncrypt: !!key,
      key,
      allRows: async () => this.store.rows,
    });
  }
  async sync(options?: SyncOptions): Promise<void> {
    const steps = syncSteps(this.store, options);
    for (let step = steps.next(); !step.done; )
      step = steps.next(await this.files.ask(step.value));
  }
  titleOf(id: string): unknown {
    return this.store.rows.get(id)?.['title']?.[1];
  }
}

const random = (): string => Math.random().toString(36);

describe('FieldFiles', () => {
  let folder: Folder;
  let a: Device;
  let b: Device;
  beforeEach(async () => {
    localStorage.clear();
    folder = new Folder();
    a = new Device(folder, 'aaaaaa');
    b = new Device(folder, 'bbbbbb');
    a.store.write('task:1', { title: 'one', notes: 'n' });
    await a.sync();
    await b.sync();
  });

  it('merges different fields of one row', async () => {
    a.store.write('task:1', { title: 'by a' });
    b.store.write('task:1', { notes: 'by b' });
    await a.sync();
    await b.sync();
    await a.sync();
    for (const { store } of [a, b]) {
      expect(store.rows.get('task:1')!['title'][1]).toBe('by a');
      expect(store.rows.get('task:1')!['notes'][1]).toBe('by b');
    }
  });

  it('sends again what somebody overwrote without looking', async () => {
    a.store.write('task:2', { title: 'by a' });
    const before = folder.files.get(MAIN_FILE)!;
    await a.sync();
    expect(a.store.dirty.size).toBe(0);
    folder.files.set(MAIN_FILE, { ...before, rev: 'other' });

    await a.sync();
    await b.sync();

    expect(b.titleOf('task:2')).toBe('by a');
  });

  it('repairs half a file, but a new device does not begin with it', async () => {
    const { text } = folder.files.get(MAIN_FILE)!;
    folder.files.set(MAIN_FILE, { text: text.slice(0, text.length / 2), rev: 'half' });

    await expectAsync(new Device(folder, 'cccccc').sync()).toBeRejectedWithError(
      SyncDataCorruptedError,
    );
    await b.sync();

    const c = new Device(folder, 'cccccc');
    await c.sync();
    expect(c.titleOf('task:1')).toBe('one');
  }, 20_000);

  it('puts everything into a base when the small file gets big', async () => {
    for (let i = 0; i < 400; i++)
      a.store.write(`task:x${i}`, { title: Array.from({ length: 8 }, random).join() });
    await a.sync();
    expect(folder.bases.length).toBe(1);
    expect(folder.files.get(MAIN_FILE)!.text.length).toBeLessThan(2000);

    await b.sync();
    expect(b.store.rows.size).toBe(a.store.rows.size);
    expect(b.store.dirty.size).toBe(0);
  });

  it('writes a new base if the one that is named is gone', async () => {
    for (let i = 0; i < 400; i++)
      a.store.write(`task:x${i}`, {
        title: `${Math.random()}`,
        notes: random() + random() + random() + random() + random(),
      });
    await a.sync();
    await b.sync();
    expect(folder.bases.length).toBe(1);
    folder.files.delete(folder.bases[0]);
    await expectAsync(new Device(folder, 'cccccc').sync()).toBeRejected();

    // Whoever has read it looks once a day whether it is still there.
    localStorage.removeItem('SUP_FIELD_SYNC_BASE_CHECKED');
    await b.sync();

    const c = new Device(folder, 'cccccc');
    await c.sync();
    expect(c.titleOf('task:x7')).toBe(a.titleOf('task:x7'));
    expect(c.titleOf('task:1')).toBe('one');
  }, 20_000);

  it('goes on without a base that is late, and does not forget it', async () => {
    for (let i = 0; i < 400; i++)
      a.store.write(`task:x${i}`, { title: Array.from({ length: 8 }, random).join() });
    await a.sync();
    const [name] = folder.bases;
    const base = folder.files.get(name)!;
    folder.files.delete(name);
    b.store.write('task:b', { title: 'by b' });

    await b.sync();
    expect(b.store.dirty.size).toBe(0);
    expect(folder.files.get(MAIN_FILE)!.text).toContain(name.slice(-37, -5));

    folder.files.set(name, base);
    await b.sync();
    await a.sync();
    expect(b.titleOf('task:x7')).toBe(a.titleOf('task:x7'));
    expect(a.titleOf('task:b')).toBe('by b');
  }, 20_000);

  it('keeps the changes of others when the password changes', async () => {
    b.store.write('task:3', { title: 'by b' });
    const other = new Device(folder, 'aaaaaa', 'secret');
    other.store = a.store;
    await other.sync({ isReplacing: true });

    await expectAsync(b.sync()).toBeRejected();
    const again = new Device(folder, 'bbbbbb', 'secret');
    again.store = b.store;
    await again.sync();
    await other.sync();

    expect(other.titleOf('task:3')).toBe('by b');
    expect(folder.files.get(MAIN_FILE)!.text).not.toContain('by b');
    await expectAsync(new Device(folder, 'x', 'wrong').sync()).toBeRejectedWithError(
      DecryptError,
    );
  });

  it('does not count a file from before a replacement', async () => {
    const before = folder.files.get(MAIN_FILE)!;
    const other = new Device(folder, 'aaaaaa', 'secret');
    other.store = a.store;
    await other.sync({ isReplacing: true });
    // Somebody with the old password was in the middle of an upload.
    folder.files.set(MAIN_FILE, { ...before, rev: 'late' });

    await other.sync();

    const c = new Device(folder, 'cccccc', 'secret');
    await c.sync();
    expect(c.titleOf('task:1')).toBe('one');
  });

  it('takes nothing that is not encrypted if it should be', async () => {
    await expectAsync(new Device(folder, 'x', 'secret').sync()).toBeRejectedWithError(
      PlaintextWhenEncryptionExpectedError,
    );
  });
});

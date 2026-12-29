// Small devices for the attacks. A "folder" is a Map of files, and every device can have its own
// (a sync tool copies between them), or all share one.
process.env.DEVICE = '../files/attack/device.mjs';
const L = await import('../../review/lib.mjs');
const { Cloud } = await import('../clouds.mjs');
export const { out, wait, add, titles, archived, tasksOf, close, newDisk } = L;
export { Cloud };
export const adapter = (dev) => ({
  readFile: async (n) => {
    await dev.onRead?.(n);
    if (!dev.folder.has(n)) throw new Error('ENOENT: File not found');
    return dev.folder.get(n);
  },
  writeFile: async (n, t) => {
    await dev.onWrite?.(n, t);
    dev.folder.set(n, t);
  },
  deleteFile: async (n) => {
    if (!dev.folder.delete(n)) throw new Error('ENOENT');
  },
});
export class Dev {
  disk = newDisk();
  /** What `invalidateAllTargets` notes when another folder is chosen. */
  isMoved = false;
  constructor(name, o) {
    Object.assign(this, { name, ...o });
  }
  async start() {
    globalThis.indexedDB = this.disk.idb;
    this.app = await L.boot(this.disk, {
      name: this.name,
      hasMeaningful: () => this.isMeaningful ?? true,
    });
    this.m = await import(`./device.mjs?${this.name}`);
    this.connect();
    return this;
  }
  connect() {
    const p = this.cloud
      ? this.m.makeProvider(this.cloud.kind, { fetch: this.fetch ?? this.cloud.fetch })
      : this.dav
        ? this.m.makeProvider('webdav', {
            url: this.dav,
            user: 'admin',
            password: 'admin',
            folder: this.path,
            fetch: this.fetch,
          })
        : this.m.makeProvider('folder', { folder: adapter(this) });
    this.files = this.m.makeFiles(this.app.engine, p, this.key);
    const ask = this.files.askFiles;
    this.files.askFiles = async (q) => {
      await this.onAsk?.(q);
      return ask(q);
    };
    this.files.isOtherAccount = async () => this.isMoved;
    this.files.noteSynced = async () => void (this.isMoved = false);
    this.backups = [];
    const kept = async () => void this.backups.push(titles(this.app));
    this.asked = 0;
    this.service = this.app.syncService({
      _backup: () => ({
        captureRecoveryPointIfMeaningful: kept,
        captureImportBackup: kept,
      }),
      _localState: {
        hasMeaningfulStoreData: async () => (this.asked++, this.isMeaningful ?? true),
      },
    });
  }
  /** The provider is made anew, as after a change of the settings. */
  sync(o) {
    return this.service._exchange(this.files, o);
  }
  useThisDevice() {
    return this.app.engine.claimAll().then(() => this.sync({ isReplacing: true }));
  }
  add(t) {
    return add(this.app, t, { id: t.replace(/\W/g, '_') });
  }
  edit(t, title) {
    this.app.dispatch(
      this.app.A.updateTask({ task: { id: t.replace(/\W/g, '_'), changes: { title } } }),
    );
  }
  /** Imports a backup, made of what `from` shows. */
  import(from) {
    const [s, base] = [from.app.state(), from.app.engine._known];
    void s;
    this.app.dispatch(
      this.app.A.loadAllData({
        appDataComplete: {
          ...structuredClone(base),
          archiveYoung: {
            task: { ids: [], entities: {} },
            timeTracking: { project: {}, tag: {} },
          },
          archiveOld: {
            task: { ids: [], entities: {} },
            timeTracking: { project: {}, tag: {} },
          },
        },
      }),
    );
  }
  async restart() {
    await close(this.app);
    await this.start();
  }
  show(label = '') {
    out(`  ${this.name}${label}: ${titles(this.app).join(', ') || '(nothing)'}`);
  }
}
export const dev = (name, o) => new Dev(name, o).start();
export const isLost = (title, ...devs) =>
  devs.every((d) => !titles(d.app).includes(title));
export const main = async (f) => {
  const t = setTimeout(() => {
    out('TIMEOUT');
    process.exit(2);
  }, 55000);
  try {
    await f();
  } catch (e) {
    out('FAILED', e?.stack ?? e);
  }
  clearTimeout(t);
  process.exit(0);
};
export const err = (p) =>
  p.then(
    () => 'ok',
    (e) => `${e.name}: ${e.message}`.slice(0, 120),
  );
import { randomBytes } from 'node:crypto';
export const noise = (n = 300) => randomBytes(n).toString('base64');
/** Enough that everything goes into a new base. */
export const bulk = (d, tag, n = 90) => {
  for (let i = 0; i < n; i++)
    d.app.dispatch(
      d.app.A.addTask({
        task: {
          ...d.app.D.task,
          id: `${tag}-${i}`,
          title: `${tag} ${i}`,
          notes: noise(),
          projectId: 'INBOX_PROJECT',
          created: Date.now(),
        },
        workContextId: 'TODAY',
        workContextType: 'TAG',
        isAddToBacklog: false,
        isAddToBottom: false,
      }),
    );
};
export const count = (d, tag) =>
  titles(d.app).filter((t) => t.startsWith(tag + ' ')).length;
export const headOf = (folder) =>
  JSON.parse(
    folder
      .get('field-sync.json')
      .split('\n')[0]
      .replace(/^\S+ \S+ /, ''),
  );
export const baseName = (h) => `field-sync-base-${h}.json`;
/** Everybody's clock goes on. */
const realNow = Date.now;
export const later = (ms) => {
  const was = Date.now;
  Date.now = () => was() + ms;
};
void realNow;

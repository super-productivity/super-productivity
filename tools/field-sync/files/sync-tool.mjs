// A sync tool between the folders of several devices, as Syncthing describes itself
// (docs.syncthing.net/users/syncing.html): it notices a change late, copies file by file,
// puts a copy in place in one step, and if two devices changed the same file, the older one
// becomes a conflict copy with another name, on every device.
import {
  chmodSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SyncTool {
  /** name -> { text, at, version } as all devices get to know it. */
  shared = new Map();
  folders = new Map();
  /** How late it notices a change. Syncthing waits 10 s; here a second is a long time. */
  delay = [50, 700];
  conflicts = 0;
  copies = 0;
  _n = 0;
  constructor(random = Math.random) {
    this.random = random;
  }
  /** What the app sees on this device. The same three calls as in the desktop app. */
  folder(device) {
    const files = new Map();
    this.folders.set(device, files);
    // A new device gets everything first.
    for (const [name, { text, at, version, isGone }] of this.shared)
      if (!isGone) files.set(name, { text, at, known: version });
    const later = (name) => {
      const file = files.get(name);
      if (file) file.isPending = true;
      this._busy(async () => {
        await this._wait();
        await this._upload(device, name);
      });
    };
    return {
      readFile: async (name) => {
        await sleep(1);
        if (!files.has(name)) throw new Error('ENOENT: File not found');
        return files.get(name).text;
      },
      writeFile: async (name, text) => {
        await sleep(1 + this.random() * 4);
        files.set(name, { text, at: Date.now(), known: files.get(name)?.known });
        later(name);
      },
      deleteFile: async (name) => {
        if (!files.delete(name)) throw new Error('ENOENT');
        later(name);
      },
    };
  }
  _wait() {
    const [min, max] = this.delay;
    return sleep(min + this.random() * (max - min));
  }
  _pending = new Set();
  _busy(job) {
    const p = job().finally(() => this._pending.delete(p));
    this._pending.add(p);
  }
  /** Resolves when every folder has what the others have. */
  async settled() {
    while (this._pending.size) await Promise.all(this._pending);
  }
  async _upload(device, name) {
    const mine = this.folders.get(device).get(name);
    const theirs = this.shared.get(name);
    if (!mine) {
      if (theirs && !theirs.isGone)
        this._share(device, name, { isGone: true, at: Date.now() });
      return;
    }
    mine.isPending = false;
    if (theirs && mine.known === theirs.version) {
      if (mine.text === theirs.text) return;
    } else if (theirs && !theirs.isGone && theirs.text !== mine.text) {
      // Changed on both sides since they last agreed.
      this.conflicts++;
      const copy = `${name.replace(/\.json$/, '')}.sync-conflict-${++this._n}.json`;
      const isMineOlder = mine.at < theirs.at;
      const loser = isMineOlder ? mine : theirs;
      this._share(undefined, copy, { text: loser.text, at: loser.at });
      if (isMineOlder) {
        this.folders
          .get(device)
          .set(name, { text: theirs.text, at: theirs.at, known: theirs.version });
        return;
      }
    }
    this._share(device, name, { text: mine.text, at: mine.at });
  }
  _share(from, name, file) {
    file.version = ++this._n;
    this.shared.set(name, file);
    const own = from && this.folders.get(from).get(name);
    if (own && own.text === file.text) own.known = file.version;
    for (const device of this.folders.keys())
      if (device !== from)
        this._busy(async () => {
          await this._wait();
          this._download(device, name);
        });
  }
  _download(device, name) {
    const files = this.folders.get(device);
    const theirs = this.shared.get(name);
    const mine = files.get(name);
    if (mine?.known === theirs.version) return;
    // Its own change is still on the way: that upload finds the conflict.
    if (mine?.isPending) return;
    this.copies++;
    if (theirs.isGone) files.delete(name);
    else files.set(name, { text: theirs.text, at: theirs.at, known: theirs.version });
  }
}

/**
 * Folders on this computer that a real tool copies, such as Syncthing in two containers:
 * REAL_FOLDERS=<folder of A>,<folder of B>. Files are written as the desktop app does it.
 */
export class RealFolders {
  constructor(paths) {
    this.paths = paths;
    this.names = ['A', 'B'];
  }
  folders = new Map();
  folder(device) {
    // A new device sits beside A.
    const dir = this.paths[Math.max(0, this.names.indexOf(device))];
    return {
      readFile: async (name) => readFileSync(join(dir, name), 'utf8'),
      writeFile: async (name, text) => {
        const temp = join(dir, `.${name}.${Math.random()}.tmp`);
        writeFileSync(temp, text);
        chmodSync(temp, 0o666);
        renameSync(temp, join(dir, name));
      },
      deleteFile: async (name) => unlinkSync(join(dir, name)),
    };
  }
  _look() {
    return this.paths.map((dir) =>
      readdirSync(dir)
        .filter((name) => !name.startsWith('.'))
        .sort()
        .map((name) => `${name} ${readFileSync(join(dir, name), 'utf8').slice(0, 40)}`)
        .join('\n'),
    );
  }
  get conflicts() {
    return readdirSync(this.paths[0]).filter((name) => /sync-conflict/.test(name)).length;
  }
  /** Both folders are the same, and stay so for a moment. */
  async settled() {
    for (let same = 0, i = 0; same < 3; i++) {
      if (i > 400) throw new Error('The folders never became the same');
      await sleep(300);
      const [a, b] = this._look();
      same = a === b ? same + 1 : 0;
    }
  }
}

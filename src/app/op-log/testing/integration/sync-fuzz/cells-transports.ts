import type {
  Answer,
  Question,
  RemoteRow,
  Row,
} from '../../../../field-sync/core/kernel';

/** The other side as the simulation sees it: it answers at once. */
export interface Transport {
  isOneRowPerId: boolean;
  ask(question: Question): Answer;
}

/** The file formats read and write apart. */
interface FileTransport {
  isOneRowPerId: boolean;
  pull(from: { cursor: unknown; life?: string }): {
    page: RemoteRow[];
    cursor: unknown;
    more: boolean;
    life: string;
  };
  push(rows: RemoteRow[]): { versions: number[]; cursor?: unknown };
}
const asking = ({ isOneRowPerId, pull, push }: FileTransport): Transport => ({
  isOneRowPerId,
  ask: ({ cursor, life, rows }) => {
    const pulled = pull({ cursor, life });
    const isFromStart = pulled.life !== life;
    // Rows were chosen before the news came in; with news they go out with the next question.
    if (!rows.length || pulled.more || pulled.page.length || isFromStart)
      return { ...pulled, isFromStart, versions: null };
    const { versions, cursor: after } = push(rows);
    return { ...pulled, isFromStart, versions, cursor: after ?? pulled.cursor };
  },
});

/** What crosses the wire: text the server cannot read (here: just opaque text). */
const seal = (row: Row): string => JSON.stringify(row);
const open = (blob: string): Row => JSON.parse(blob);

/**
 * SuperSync: one opaque blob per row, a version per row and one counter per
 * account. In SQL: upsert where version = base, all rows or none.
 */
export class RecordServer {
  head = 0;
  life = 1;
  rows = new Map<string, { version: number; blob: string }>();
  /** Deliberate defect: accept every push. */
  skipsVersionCheck = false;
  stats = { pushes: 0, stale: 0, blobsWritten: 0, bytesWritten: 0 };

  copy(): { head: number; rows: Map<string, { version: number; blob: string }> } {
    return { head: this.head, rows: new Map(this.rows) };
  }

  /** The operator restores an old backup: rows are gone, versions are reused. */
  restore(old: ReturnType<RecordServer['copy']>): void {
    this.head = old.head;
    this.rows = new Map(old.rows);
    this.life++;
  }

  /** The day benchmark counts requests, so it uses a realistic page. */
  static pageSize = 5;

  /** As in `field-sync.store.ts` on the server. */
  client(pageSize = RecordServer.pageSize): Transport {
    return {
      isOneRowPerId: true,
      ask: ({ cursor, life, rows }) => {
        const before = this.head;
        const isKnown = life === `server-${this.life}`;
        const since = isKnown ? ((cursor as number | undefined) ?? 0) : 0;
        const newer = [...this.rows]
          .filter(([, r]) => r.version > since)
          .sort((a, b) => a[1].version - b[1].version);
        const page = newer.slice(0, pageSize);
        let versions: number[] | null = null;
        if (rows.length) {
          this.stats.pushes++;
          const isStale =
            !isKnown ||
            rows.some((r) => (this.rows.get(r.id)?.version ?? 0) !== r.version);
          if (isStale && !this.skipsVersionCheck) this.stats.stale++;
          else
            versions = rows.map(({ id, row }) => {
              const blob = seal(row);
              this.stats.blobsWritten++;
              this.stats.bytesWritten += blob.length;
              this.rows.set(id, { version: ++this.head, blob });
              return this.head;
            });
        }
        const more = newer.length > page.length;
        return {
          life: `server-${this.life}`,
          isFromStart: !isKnown,
          versions,
          page: page.map(([id, r]) => ({ id, version: r.version, row: open(r.blob) })),
          cursor: more ? page[page.length - 1][1].version : versions ? this.head : before,
          more,
        };
      },
    };
  }
}

/**
 * WebDAV, Dropbox, OneDrive, a local folder: every device writes only its own
 * files, so there is no write to race and no conditional upload to rely on. A
 * file holds the rows its device changed; after a few, the device replaces its
 * own files with one that holds all rows it knows.
 */
export class Folder {
  readonly files = new Map<string, string>();
  writes = 0;
  /** Set by the day benchmark: called with every file sent or fetched. */
  onUpload: (text: string) => void = () => undefined;
  onDownload: (text: string) => void = () => undefined;
  onRequest: () => void = () => undefined;
  /** Test hook: which files a listing leaves out (a lagging provider). */
  hides: (name: string) => boolean = () => false;

  client(device: string, allRows: () => RemoteRow[], maxFiles = 4): Transport {
    const own = (): string[] =>
      [...this.files.keys()].filter((f) => f.startsWith(`${device}.`)).sort();
    const write = (rows: RemoteRow[]): void => {
      const last = own().pop();
      const n = last ? Number(last.split('.')[1]) + 1 : 1;
      this.writes++;
      const text = JSON.stringify(rows.map((r) => [r.id, r.row]));
      this.onUpload(text);
      this.files.set(`${device}.${String(n).padStart(8, '0')}`, text);
    };
    return asking({
      isOneRowPerId: false,
      pull: ({ cursor, life }) => {
        const read = new Set(
          life === 'folder' ? ((cursor as string[] | undefined) ?? []) : [],
        );
        this.onRequest();
        const listed = [...this.files.keys()]
          .filter((f) => !f.startsWith(`${device}.`) && !this.hides(f))
          .sort();
        const page: RemoteRow[] = [];
        for (const name of listed) {
          if (read.has(name)) continue;
          this.onDownload(this.files.get(name)!);
          for (const [id, row] of JSON.parse(this.files.get(name)!)) {
            page.push({ id, version: 0, row });
          }
        }
        // A file that is gone was replaced by a later one of the same device.
        return { page, cursor: listed, more: false, life: 'folder' };
      },
      push: (rows) => {
        write(rows);
        const files = own();
        if (files.length > maxFiles) {
          write(allRows());
          for (const name of files) {
            this.onRequest();
            this.files.delete(name);
          }
        }
        return { versions: rows.map(() => 0) };
      },
    });
  }
}

/**
 * The other proposal for WebDAV, Dropbox, OneDrive and a folder: a single file with
 * every row. A device reads it when its revision changed, merges, and writes it back
 * whole. The harness never lets two syncs race, so the conditional upload is not needed.
 */
export class OneFile {
  rev = 0;
  content = '[]';
  onUpload: (text: string) => void = () => undefined;
  onDownload: (text: string) => void = () => undefined;
  onRequest: () => void = () => undefined;
  stats = {
    revChecks: 0,
    downloads: 0,
    downloadedBytes: 0,
    uploads: 0,
    uploadedBytes: 0,
  };

  client(allRows: () => ReadonlyMap<string, Row>): Transport {
    return asking({
      isOneRowPerId: true,
      pull: ({ cursor, life }) => {
        this.stats.revChecks++;
        this.onRequest();
        if (life === 'file' && cursor === this.rev) {
          return { page: [], cursor, more: false, life };
        }
        this.stats.downloads++;
        this.stats.downloadedBytes += this.content.length;
        this.onDownload(this.content);
        const page = (JSON.parse(this.content) as [string, Row][]).map(([id, row]) => ({
          id,
          version: 0,
          row,
        }));
        return { page, cursor: this.rev, more: false, life: 'file' };
      },
      push: (rows) => {
        this.content = JSON.stringify([...allRows()]);
        this.rev++;
        this.stats.uploads++;
        this.stats.uploadedBytes += this.content.length;
        this.onUpload(this.content);
        return { versions: rows.map(() => 0), cursor: this.rev };
      },
    });
  }
}

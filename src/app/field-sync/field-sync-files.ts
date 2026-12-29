import { decrypt, encrypt } from '@sp/sync-core';
import { md5 } from 'hash-wasm';
import { nanoid } from 'nanoid';
import {
  DecryptError,
  DecryptNoPasswordError,
  EncryptNoPasswordError,
  InvalidDataSPError,
  NetworkUnavailableSPError,
  PlaintextWhenEncryptionExpectedError,
  RemoteFileNotFoundAPIError,
  SyncDataCorruptedError,
  UploadRevToMatchMismatchAPIError,
} from '../op-log/core/errors/sync-errors';
import {
  compressWithGzipToString,
  decompressGzipFromString,
} from '../op-log/encryption/compression-handler';
import type { FileSyncProvider } from '../op-log/sync-providers/provider.interface';
import { SyncProviderId } from '../op-log/sync-providers/provider.const';
import { DEFECT } from './core/defect';
import { Answer, isAhead, mergeRow, Question, RemoteRow, Row } from './core/kernel';
import { pack, unpack } from './core/pack';

/** The only file that is ever written twice. */
export const MAIN_FILE = 'field-sync.json';
/** A base is named by its content, so nobody can change what a name stands for. */
export const baseFileOf = (hash: string): string => `field-sync-base-${hash}.json`;

const VERSION = 1;
const DAY = 86_400_000;
/** A device that is behind may still name an old base. After this long it is deleted. */
const KEEP_OLD_BASES_MS = 7 * DAY;
/** So long, a base that cannot be read is late or the storage has a problem. Then it is lost. */
const LATE_COPY_MS = 7 * DAY;
const TRIES = 5;
const WRITTEN_BASES_KEY = 'SUP_FIELD_SYNC_BASES';
/** Which base this device last saw in the storage, and when. */
const CHECKED_BASE_KEY = 'SUP_FIELD_SYNC_BASE_CHECKED';
/** One row says when all data was last replaced by a person, see the engine. */
const REPLACEMENT_ROW = 'app:replaced';

/** Readable without the password: it has nothing in it but random names and sizes. */
interface Head {
  v: number;
  /** `<number>.<origin>.<random>`: the number goes up when everything is replaced. */
  life: string;
  base?: string;
  baseSize?: number;
  /** Bases that were replaced, and when. */
  old?: Record<string, number>;
  /** A file like a base: what somebody had seen of the account before replacing it. */
  gone?: string;
}
interface Content {
  head: Head;
  rows: Map<string, Row>;
}
interface MainFile {
  /** Undefined if there is no file, or one whose revision nobody can tell. */
  rev?: string;
  hash?: string;
  /** Undefined if there is no file, or half of one, or one from before a replacement. */
  content?: Content;
  isBroken?: boolean;
  life?: string;
}
/** What this device last saw. It is saved together with the rows. */
interface FileCursor {
  rev?: string;
  hash?: string;
  base?: string;
  /** What the small file had: a row that is gone from it was overwritten by somebody. */
  ids: string[];
  /** This base was named, but could not be read, and since when. */
  owed?: { base: string; since: number };
}

export interface FieldFilesOptions {
  provider: FileSyncProvider<SyncProviderId>;
  isEncrypt: boolean;
  key: string | undefined;
  /** Every row that this device has, also those on disk. */
  allRows: () => Promise<ReadonlyMap<string, Row>>;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const generationOf = (life = '0.'): number => parseInt(life, 10) || 0;

/**
 * Field sync over a storage that only knows files: a small one that everybody writes, with
 * what changed lately, on top of a large one that is never changed.
 *
 * Nothing here relies on the storage to refuse an outdated write. Some do not, and Apache
 * accepts two that arrive together. Then one of them is gone from the file, but not from
 * the device that wrote it: with the next look it sees what is missing and sends it again.
 */
export class FieldFiles {
  /** The small file as last read or written, to not fetch it again for a write. */
  private _seen?: MainFile;

  constructor(private readonly _options: FieldFilesOptions) {}

  async ask(question: Question): Promise<Answer> {
    for (let attempt = 1; ; attempt++) {
      try {
        if (question.replaces) return await this._replace(question);
        const file = await this._readMain(question);
        const news = file && (await this._newsOf(file, question));
        if (news) return news;
        const cursor = question.cursor as FileCursor;
        if (!question.rows.length)
          return this._answer(
            question.life!,
            file ? { ...cursor, rev: file.rev } : cursor,
          );
        return await this._add(question, file!);
      } catch (e) {
        if (!(e instanceof UploadRevToMatchMismatchAPIError) || attempt === TRIES)
          throw e;
        // Somebody was faster. Not at the same moment again.
        this._seen = undefined;
        await sleep(Math.random() * 200 * attempt);
      }
    }
  }

  /** Nothing of this account stays in the storage. */
  async deleteAll(): Promise<void> {
    let head: Head | undefined;
    try {
      const { dataStr } = await this._options.provider.downloadFile(MAIN_FILE);
      head = (await splitText(dataStr))?.head;
    } catch (e) {
      if (!(e instanceof RemoteFileNotFoundAPIError || e instanceof InvalidDataSPError))
        throw e;
    }
    await this._remove(MAIN_FILE);
    const written = readWritten().map(([name]) => name);
    for (const name of new Set([
      ...(head?.base ? [head.base] : []),
      ...(head?.gone ? [head.gone] : []),
      ...Object.keys(head?.old ?? {}),
      ...written,
    ]))
      await this._remove(baseFileOf(name));
    localStorage.removeItem(WRITTEN_BASES_KEY);
    this._seen = undefined;
  }

  // ------------------------------------------------------------------------- reading

  /** Undefined if the storage says that nothing has changed. */
  private async _readMain({
    life,
    cursor,
    rows,
  }: Question): Promise<MainFile | undefined> {
    const { provider } = this._options;
    // Only these two answer that without sending the file, and never say the same of two texts.
    if (
      provider.id === SyncProviderId.Dropbox ||
      provider.id === SyncProviderId.OneDrive
    ) {
      const held = this._seen?.rev ? this._seen : undefined;
      const known = held?.rev ?? (cursor as FileCursor | undefined)?.rev;
      // For a write the content is needed, too.
      if (known && (held || !rows.length)) {
        const rev = await provider.getFileRev(MAIN_FILE, known).then(
          (r) => r.rev,
          (e) => {
            if (e instanceof RemoteFileNotFoundAPIError) return undefined;
            throw e;
          },
        );
        if (rev === known) return held;
      }
    }
    for (let attempt = 1; ; attempt++) {
      let file: MainFile;
      try {
        const { rev, dataStr } = await provider.downloadFile(MAIN_FILE);
        file = await this._open(rev, dataStr, life);
      } catch (e) {
        if (e instanceof RemoteFileNotFoundAPIError) {
          // A proxy says the same while the server behind it is starting (#12876).
          await provider.assertStorageAnswers?.();
          return (this._seen = {});
        }
        // An empty file, or a few bytes of one.
        if (!(e instanceof InvalidDataSPError)) throw e;
        file = { isBroken: true };
      }
      // Another device may be in the middle of writing it.
      const isSame = this._seen?.isBroken && this._seen.hash === file.hash;
      if (!file.isBroken || isSame || attempt === 3) return (this._seen = file);
      await sleep(1000);
    }
  }

  private async _open(rev: string, text: string, life?: string): Promise<MainFile> {
    const hash = await md5(text);
    if (this._seen?.hash === hash) return { ...this._seen, rev };
    const parts = await splitText(text);
    if (!parts) return { rev, hash, isBroken: true };
    // From before everything was replaced, maybe with another password: it does not count.
    if (generationOf(parts.head.life) < generationOf(life))
      return { rev, hash, life: parts.head.life };
    return { rev, hash, life: parts.head.life, content: await this._decode(parts) };
  }

  /** What the files have that this device has not seen. Undefined if there is nothing. */
  private async _newsOf(
    file: MainFile,
    { life, cursor }: Question,
  ): Promise<Answer | undefined> {
    const seen = cursor as FileCursor | undefined;
    if (!file.content) {
      if (life === undefined && file.isBroken)
        throw new SyncDataCorruptedError('the file is not complete', MAIN_FILE);
      // Everything that is here goes there again. The second time it is written.
      if (seen && !seen.hash && !seen.base) return undefined;
      return this._answer(life ?? newLife(), { ids: [] }, [], true);
    }
    const { head, rows } = file.content;
    const owed = seen?.owed?.base === head.base ? seen?.owed : undefined;
    const isLost = !!owed && Date.now() - owed.since > LATE_COPY_MS;
    const isSame = seen?.hash === file.hash && life === head.life;
    if (isSame && (!owed || !owed.since)) return this._checkBase(head, seen!, rows);
    const news = [...rows].map(([id, row]) => ({ id, version: 0, row }));
    const next: FileCursor = {
      rev: file.rev,
      hash: file.hash,
      base: head.base,
      ids: [...rows.keys()],
    };
    const isKnownBase = seen?.base === head.base && (!!head.base || !!seen?.hash);
    if (life === head.life && isKnownBase) {
      // The base has what it had. A row that this device saw here and that is gone counts
      // as an empty one: then it is sent again.
      if (DEFECT.is !== 'noSecondLook')
        for (const id of seen!.ids)
          if (!rows.has(id)) news.push({ id, version: 0, row: {} });
      return news.length ? this._answer(head.life, next, news) : undefined;
    }
    const replaced = await this._replacedBy(head, life);
    const answer = (
      cursorNow: FileCursor,
      page: RemoteRow[],
      isFromStart = true,
    ): Answer => ({
      ...this._answer(head.life, cursorNow, page, isFromStart),
      replaced,
    });
    if (!head.base) return answer(next, news);
    const base = isLost ? undefined : await this._readRows(head.base);
    if (!base) {
      if (life === undefined) throw notThereYet();
      const since = isLost ? 0 : (owed?.since ?? Date.now());
      const cursorNow = { ...next, base: undefined, owed: { base: head.base, since } };
      // Lost: everything here counts as missing there, and is written with the next question.
      if (isLost) return answer(cursorNow, news);
      // Late, or the storage has a problem: go on with the small file, and look again.
      if (isSame) return undefined;
      // Without the base, nobody can tell what of the old account goes.
      if (life !== head.life) throw notThereYet();
      return answer(cursorNow, news, false);
    }
    noteChecked(head.base);
    for (const [id, row] of rows) base.set(id, mergeRow(base.get(id), row));
    return answer(
      next,
      [...base].map(([id, row]) => ({ id, version: 0, row })),
    );
  }

  /**
   * Whoever has read a base does not need it again, and would not notice that it is gone.
   * A new device would. So it is looked at once a day, and written again if need be.
   */
  private async _checkBase(
    { base, life }: Head,
    seen: FileCursor,
    rows: ReadonlyMap<string, Row>,
  ): Promise<Answer | undefined> {
    if (!base || seen.base !== base || wasChecked(base)) return undefined;
    if (await this._readRows(base)) {
      noteChecked(base);
      return undefined;
    }
    const cursor = { ...seen, base: undefined, owed: { base, since: 0 } };
    const page = [...rows].map(([id, row]) => ({ id, version: 0, row }));
    return this._answer(life, cursor, page, true);
  }

  /** See `Answer.replaced`. If it cannot be told, nothing goes. */
  private async _replacedBy(
    { life, gone }: Head,
    mine: string | undefined,
  ): Promise<ReadonlyMap<string, Row>> {
    const isReplaced = !!mine && generationOf(life) > generationOf(mine);
    if (!isReplaced || !gone) return new Map();
    return (await this._readRows(gone)) ?? new Map();
  }

  /** The rows of a base. Undefined if it is not there, or not all of it. */
  private async _readRows(name: string): Promise<Map<string, Row> | undefined> {
    const { provider } = this._options;
    for (let attempt = 1; ; attempt++) {
      try {
        const { dataStr } = await provider.downloadFile(baseFileOf(name));
        const parts = (await md5(dataStr)) === name && (await splitText(dataStr));
        if (parts) return (await this._decode(parts)).rows;
      } catch (e) {
        if (!(e instanceof RemoteFileNotFoundAPIError || e instanceof InvalidDataSPError))
          throw e;
        await provider.assertStorageAnswers?.();
      }
      if (attempt === 3) return undefined;
      await sleep(500);
    }
  }

  private _answer(
    life: string,
    cursor: FileCursor,
    page: RemoteRow[] = [],
    isFromStart = false,
    versions: number[] | null = null,
  ): Answer {
    return { life, cursor, page, isFromStart, versions, more: false };
  }

  // ------------------------------------------------------------------------- writing

  /** Puts rows into the small file, or everything into a new base if that gets too big. */
  private async _add({ life, cursor, rows }: Question, file: MainFile): Promise<Answer> {
    const seen = cursor as FileCursor;
    const was = file.content;
    let next = new Map(was?.rows);
    for (const { id, row } of rows) next.set(id, mergeRow(next.get(id), row));
    const now = Date.now();
    const old = { ...was?.head.old };
    for (const name in old)
      if (now - old[name] > KEEP_OLD_BASES_MS && name !== was?.head.base) {
        await this._remove(baseFileOf(name));
        delete old[name];
      }
    // A base that is only late is still the account's, but nobody can put it into a new one.
    const isLate = !!seen.owed && now - seen.owed.since <= LATE_COPY_MS;
    let head: Head = {
      v: VERSION,
      life: life!,
      ...(seen.base || isLate
        ? { base: was?.head.base, baseSize: was?.head.baseSize }
        : {}),
      ...(was?.head.gone ? { gone: was.head.gone } : {}),
      old,
    };
    let text = await this._encode(head, next);
    if (
      !isLate &&
      text.length > Math.max(20_000, Math.sqrt((head.baseSize ?? 0) * 500))
    ) {
      const all = await this._options.allRows();
      const base = await this._writeBase(life!, all);
      if (was?.head.base) old[was.head.base] = now;
      // The same rows make the same file: then it is an old one that is in use again.
      delete old[base.base];
      next = new Map([...next].filter(([id, row]) => isAhead(row, all.get(id))));
      head = { ...head, ...base };
      text = await this._encode(head, next);
    }
    const written = await this._writeMain(text, file, { head, rows: next });
    if (isLate) Object.assign(written, { base: undefined, owed: seen.owed });
    await this._removeUnused(head);
    return this._answer(
      life!,
      written,
      [],
      false,
      rows.map(() => 0),
    );
  }

  /** These rows take the place of everything that is there. */
  private async _replace({ life: mine, rows }: Question): Promise<Answer> {
    let file: MainFile = {};
    let parts: Parts | undefined;
    try {
      const { rev, dataStr } = await this._options.provider.downloadFile(MAIN_FILE);
      file = { rev };
      parts = await splitText(dataStr);
    } catch (e) {
      if (e instanceof InvalidDataSPError) file = { isBroken: true };
      else if (!(e instanceof RemoteFileNotFoundAPIError)) throw e;
    }
    const head = parts?.head;
    const number = Math.max(generationOf(head?.life), generationOf(mine)) + 1;
    const origin = (head?.life ?? mine)?.split('.')[1] ?? nanoid();
    const life = `${number}.${origin}.${nanoid(6)}`;
    const gone = parts && (await this._keepWhatGoes(life, parts, rows));
    const base = await this._writeBase(
      life,
      new Map(rows.map(({ id, row }) => [id, row])),
    );
    const next: Head = {
      v: VERSION,
      life,
      ...base,
      ...(gone ? { gone } : {}),
      old: { ...head?.old },
    };
    for (const name of [head?.base, head?.gone])
      if (name && name !== base.base && name !== gone) next.old![name] = Date.now();
    const text = await this._encode(next, new Map());
    const cursor = await this._writeMain(text, file, { head: next, rows: new Map() });
    return this._answer(
      life,
      cursor,
      [],
      false,
      rows.map(() => 0),
    );
  }

  /**
   * "Use this device's data" also takes away what the others have, but only what this device
   * could know of: somebody may have written since, and "written" is not "seen by anybody".
   */
  private async _keepWhatGoes(
    life: string,
    parts: Parts,
    rows: RemoteRow[],
  ): Promise<string | undefined> {
    const mine = rows.find(({ id }) => id === REPLACEMENT_ROW)?.row;
    if (!mine) return undefined;
    let was: Map<string, Row>;
    try {
      const content = await this._decode(parts);
      const { base } = content.head;
      const old = base ? await this._readRows(base) : new Map<string, Row>();
      if (!old) return undefined;
      was = old;
      for (const [id, row] of content.rows) was.set(id, mergeRow(was.get(id), row));
    } catch (e) {
      // With another password. Then nothing is taken away from the others.
      return undefined;
    }
    // Only the password is new.
    if (!isAhead(mine, was.get(REPLACEMENT_ROW))) return undefined;
    return (await this._writeBase(life, was)).base;
  }

  private async _writeMain(
    text: string,
    file: MainFile,
    content: Content,
  ): Promise<FileCursor> {
    const { rev } = await this._options.provider.uploadFile(
      MAIN_FILE,
      text,
      file.rev ?? null,
      // There is something, but it has no revision that could be named.
      !!file.isBroken && !file.rev,
    );
    const hash = await md5(text);
    this._seen = { rev, hash, content, life: content.head.life };
    return { rev, hash, base: content.head.base, ids: [...content.rows.keys()] };
  }

  private async _writeBase(
    life: string,
    rows: ReadonlyMap<string, Row>,
  ): Promise<{ base: string; baseSize: number }> {
    const text = await this._encode({ v: VERSION, life }, rows);
    const base = await md5(text);
    // First the note: if the app is closed now, the file is found and deleted later.
    saveWritten([...readWritten(), [base, Date.now()]]);
    await this._options.provider.uploadFile(baseFileOf(base), text, null, true);
    noteChecked(base);
    return { base, baseSize: text.length };
  }

  /** Bases that this device wrote and that never came into use. */
  private async _removeUnused({ base, gone, old = {} }: Head): Promise<void> {
    const written = readWritten();
    if (!written.length) return;
    const left: [string, number][] = [];
    for (const entry of written) {
      const [name, at] = entry;
      if (name === base || name === gone || name in old) continue;
      if (Date.now() - at < DAY) left.push(entry);
      else await this._remove(baseFileOf(name));
    }
    saveWritten(left);
  }

  /** What stays behind costs only space. */
  private async _remove(name: string): Promise<void> {
    try {
      await this._options.provider.removeFile(name);
    } catch (e) {
      if (name === MAIN_FILE && !(e instanceof RemoteFileNotFoundAPIError)) throw e;
    }
  }

  // ------------------------------------------------------------------------- the text

  private async _encode(head: Head, rows: ReadonlyMap<string, Row>): Promise<string> {
    const { isEncrypt, key } = this._options;
    if (isEncrypt && !key) throw new EncryptNoPasswordError('The password is missing');
    const headText = JSON.stringify(head);
    const inside = JSON.stringify([
      headText,
      [...rows].map(([id, row]) => [id, pack(row)]),
    ]);
    const packed = await compressWithGzipToString(inside);
    const body = isEncrypt ? await encrypt(packed, key!) : packed;
    return `FS${VERSION}${isEncrypt ? 'E' : ''} ${await md5(headText + body)} ${headText}\n${body}`;
  }

  private async _decode({ head, headText, body, isEncrypted }: Parts): Promise<Content> {
    const { isEncrypt, key } = this._options;
    if (isEncrypt && !isEncrypted)
      throw new PlaintextWhenEncryptionExpectedError({
        isCompressed: true,
        modelVersion: head.v,
      });
    let packed = body;
    if (isEncrypted) {
      if (!key) throw new DecryptNoPasswordError('The files are encrypted');
      try {
        packed = await decrypt(body, key);
      } catch (e) {
        throw new DecryptError('Could not decrypt the files of this account', e);
      }
    }
    const [inside, rows] = JSON.parse(await decompressGzipFromString(packed)) as [
      string,
      [string, ReturnType<typeof pack>][],
    ];
    if (inside !== headText)
      throw new DecryptError('What is written on the file is not what is in it');
    return { head, rows: new Map(rows.map(([id, row]) => [id, unpack(row)])) };
  }
}

interface Parts {
  head: Head;
  headText: string;
  body: string;
  isEncrypted: boolean;
}

/** Undefined if it is not the whole file: half an upload, or two that were mixed up. */
const splitText = async (text: string): Promise<Parts | undefined> => {
  const end = text.indexOf('\n');
  const match = /^FS(\d+)(E?) ([0-9a-f]{32}) (\{.*\})$/.exec(text.slice(0, end));
  if (end < 0 || !match) return undefined;
  const [, version, encrypted, sum, headText] = match;
  if (Number(version) > VERSION)
    throw new SyncDataCorruptedError('it was written by a newer app', MAIN_FILE, true);
  const body = text.slice(end + 1);
  if ((await md5(headText + body)) !== sum && DEFECT.is !== 'noChecksum')
    return undefined;
  return { head: JSON.parse(headText), headText, body, isEncrypted: !!encrypted };
};

const newLife = (): string => `0.${nanoid()}.${nanoid(6)}`;
const notThereYet = (): Error =>
  new NetworkUnavailableSPError('Not all files of this account are there yet');

const noteChecked = (base: string): void =>
  localStorage.setItem(CHECKED_BASE_KEY, `${base} ${Date.now()}`);
const wasChecked = (base: string): boolean => {
  const [name, at] = localStorage.getItem(CHECKED_BASE_KEY)?.split(' ') ?? [];
  return name === base && Date.now() - Number(at) < DAY;
};

const readWritten = (): [name: string, at: number][] =>
  JSON.parse(localStorage.getItem(WRITTEN_BASES_KEY) ?? '[]');
const saveWritten = (written: [string, number][]): void =>
  localStorage.setItem(WRITTEN_BASES_KEY, JSON.stringify(written));

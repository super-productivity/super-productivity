import { createHash, randomBytes } from 'node:crypto';
import { CURRENT_SCHEMA_VERSION } from '@sp/shared-schema';
import { KNOWN_ACTION_TYPES } from '../../../src/app/op-log/core/action-types.enum';
import { isLwwUpdateActionType } from '../../../src/app/op-log/core/lww-update-action-types';
import {
  FULL_STATE_OP_TYPES,
  Operation,
} from '../../../src/app/op-log/core/operation.types';
import { AppHost, SavedState } from './app-host';
import { Vault } from './vault';
import { Keys, Secrets, StopError, Wire } from './wire';

/** Newer code starts again from the log if the saved state misses changes older code didn't know. */
const BUILD = process.env['MCP_BUILD'] ?? 'trial';
/** Save again when this many changes have come in since. In between, the log itself is enough. */
const SAVE_EVERY = Number(process.env['MCP_SAVE_EVERY'] ?? 25);
const MAX_TRIES = 5;
const REPEAT_WINDOW_MS = 120_000;

interface StoredState {
  build: string;
  seq: number;
  state: SavedState;
  /** The archive is a file of its own, as most calls don't need it. */
  archiveFile: string;
  /** It misses a change this code didn't know. */
  isUnknown?: boolean;
}
/** Written before an upload, so that a lost answer or a crash can be cleared up afterwards. */
interface Journal {
  call: string;
  at: number;
  ops: Operation[];
  answer: unknown;
  isDone: boolean;
  /** The assistant got the answer, so the same call again is meant. */
  isHeard?: boolean;
}

export interface Tool {
  isWrite: boolean;
  /** Doing it twice has another result than doing it once. */
  isOnceOnly?: boolean;
  run: (host: AppHost, args: Record<string, unknown>) => Promise<unknown>;
}

/** Runs one at a time: the app's code has state per process, and the time zone is one, too. */
let turn: Promise<unknown> = Promise.resolve();
const alone = <T>(
  { timeZone, clientId }: Secrets,
  work: (host: AppHost) => Promise<T>,
): Promise<T> => {
  const run = turn.then(async () => {
    if (process.env['TZ'] !== timeZone) process.env['TZ'] = timeZone;
    const host = new AppHost(clientId);
    try {
      return await work(host);
    } finally {
      host.destroy();
    }
  });
  turn = run.catch(() => undefined);
  return run;
};

export class Account {
  private _secrets?: Secrets;
  private _last: Promise<unknown> = Promise.resolve();

  constructor(private readonly _vault: Vault) {}

  async connect(secrets: Omit<Secrets, 'clientId'>): Promise<void> {
    const clientId = `M_${randomBytes(4).toString('hex')}`;
    await this._vault.write('secrets', { ...secrets, clientId });
    await this._vault.write('keys', {});
  }

  /** One call of the assistant. Calls of the same connection wait for each other. */
  call(tool: Tool, args: Record<string, unknown>): Promise<unknown> {
    const run = this._last.then(() => this._call(tool, args));
    this._last = run.catch(() => undefined);
    return run;
  }

  /** The connection broke before the answer was sent: the same call again is a repeat. */
  notHeard(): Promise<void> {
    const run = this._last.then(async () => {
      const journal = await this._vault.read<Journal>('journal');
      if (journal) await this._vault.write('journal', { ...journal, isHeard: false });
    });
    this._last = run.catch(() => undefined);
    return run;
  }

  private async _call(tool: Tool, args: Record<string, unknown>): Promise<unknown> {
    const secrets = (this._secrets ??= await this._vault.read<Secrets>('secrets'));
    if (!secrets) throw new StopError('Unknown connection.');
    const keys = (await this._vault.read<Keys>('keys')) ?? {};
    const keyCount = Object.keys(keys).length;
    const wire = new Wire(secrets, keys);
    const call = createHash('sha256')
      .update(JSON.stringify([tool.run.toString(), args]))
      .digest('hex');
    try {
      for (let i = 0; i < MAX_TRIES; i++) {
        const done = await this._try(secrets, wire, tool, args, call);
        if (done) return done.answer;
      }
      throw new Error('Other devices keep changing the same entries. Try again.');
    } finally {
      if (Object.keys(keys).length !== keyCount) await this._vault.write('keys', keys);
    }
  }

  /** Undefined if somebody else was faster: then the whole call runs again on what is new. */
  private async _try(
    secrets: Secrets,
    wire: Wire,
    tool: Tool,
    args: Record<string, unknown>,
    call: string,
  ): Promise<{ answer: unknown } | undefined> {
    let stored = await this._vault.read<StoredState>('state');
    if (stored?.isUnknown && stored.build !== BUILD) stored = undefined;
    let { ops, seq, isGap } = await wire.download(stored?.seq ?? 0);
    let own = 0;
    if (isGap) {
      // The server lost something. Own changes still have to count on from where they were.
      own = stored?.state.clock[secrets.clientId] ?? 0;
      stored = undefined;
      ({ ops, seq, isGap } = await wire.download(0));
      // An app that still has everything has to fill it again, not a newcomer.
      if (!ops.length)
        throw new StopError(
          'The sync server has lost the data. Open the app and sync first.',
        );
    }
    // A newer app may write in a way this code can't read. Then it must not guess.
    if (ops.some((op) => op.schemaVersion > CURRENT_SCHEMA_VERSION))
      throw new StopError(
        'A newer app version is in use. The server has to be updated first.',
      );
    const journal = await this._vault.read<Journal>('journal');
    const isRepeat =
      !!tool.isOnceOnly &&
      journal?.call === call &&
      Date.now() - journal.at < REPEAT_WINDOW_MS;
    if (journal && !journal.isDone) {
      const landed = new Set(ops.map((op) => op.id));
      const missing = journal.ops.filter((op) => !landed.has(op.id));
      // Nothing of it in the log: it never happened, and the assistant got an error.
      if (missing.length < journal.ops.length) {
        // The rest only if the assistant asks again. Later it could undo newer changes.
        if (missing.length && isRepeat) await this._finish(wire, journal);
        await this._vault.write('journal', { ...journal, isDone: true });
        return undefined;
      }
    }
    if (isRepeat && journal.isDone && !journal.isHeard) return { answer: journal.answer };

    const lastFull = ops.findLastIndex((op) => FULL_STATE_OP_TYPES.has(op.opType));
    if (lastFull > 0) ops = ops.slice(lastFull);
    const { made, answer } = await alone(secrets, async (host) => {
      if (stored) {
        const { archiveFile } = stored;
        host.load(stored.state, () => this._vault.read(archiveFile));
      }
      if (own) host.countFrom(own);
      await host.apply(ops);
      if (!stored || ops.length >= SAVE_EVERY) await this._save(host, seq, stored, ops);
      const result = await tool.run(host, args);
      await host.settle();
      if (host.errors.length) throw host.errors[0];
      return { made: tool.isWrite ? [...host.made] : [], answer: result };
    });
    if (!made.length) return { answer };
    return (await this._send(wire, made, seq, {
      call,
      at: Date.now(),
      ops: made,
      answer,
      isDone: false,
    }))
      ? { answer }
      : undefined;
  }

  /** True if everything is in the log, false if nothing is. */
  private async _send(
    wire: Wire,
    made: Operation[],
    seq: number,
    journal: Journal,
  ): Promise<boolean> {
    await this._vault.write('journal', journal);
    let landed = 0;
    for (let i = 0; i < made.length; i += 100) {
      const part = made.slice(i, i + 100);
      const results = await wire.upload(part, seq);
      if (process.env['MCP_DIE_AFTER_UPLOAD']) process.exit(9);
      const isIn = (id: string): boolean => {
        const r = results.find((x) => x.opId === id);
        return !!r && (r.accepted || r.errorCode === 'DUPLICATE_OPERATION');
      };
      const accepted = part.filter((op) => isIn(op.id)).length;
      landed += accepted;
      const refused = results.find(
        (r) => !r.accepted && r.errorCode !== 'DUPLICATE_OPERATION',
      );
      if (refused && !/CONFLICT|INTERNAL/.test(refused.errorCode ?? ''))
        throw new StopError(`The sync server refused a change: ${refused.errorCode}`);
      if (accepted < part.length) {
        if (!landed) return false;
        await this._finish(wire, journal);
        break;
      }
    }
    await this._vault.write('journal', { ...journal, isDone: true, isHeard: true });
    return true;
  }

  /** Part of a call is in the log and part was refused: do the rest again on top of what is new. */
  private async _finish(wire: Wire, journal: Journal): Promise<void> {
    const secrets = this._secrets as Secrets;
    let missing = journal.ops;
    const done: Operation[] = [];
    for (let i = 0; i < MAX_TRIES; i++) {
      const stored = await this._vault.read<StoredState>('state');
      const { ops, seq } = await wire.download(stored?.seq ?? 0);
      const landed = new Set(ops.map((op) => op.id));
      done.push(...missing.filter((op) => landed.has(op.id)));
      missing = missing.filter((op) => !landed.has(op.id));
      if (!missing.length) return;
      const again = await alone(secrets, async (host) => {
        if (stored) host.load(stored.state, () => this._vault.read(stored.archiveFile));
        await host.apply(ops);
        await host.redo(missing);
        return [...host.made];
      });
      await this._vault.write('journal', { ...journal, ops: [...done, ...again] });
      for (let k = 0; k < again.length; k += 100)
        await wire.upload(again.slice(k, k + 100), seq);
      missing = again;
    }
    throw new Error('Only part of the change went through. Look before trying again.');
  }

  private async _save(
    host: AppHost,
    seq: number,
    before: StoredState | undefined,
    ops: Operation[],
  ): Promise<void> {
    const { state, archive } = host.save();
    const archiveFile = archive || !before ? `archive-${seq}` : before.archiveFile;
    if (archive || !before) await this._vault.write(archiveFile, archive ?? {});
    const isUnknown = ops.some(
      (op) =>
        !KNOWN_ACTION_TYPES.has(op.actionType) && !isLwwUpdateActionType(op.actionType),
    );
    await this._vault.write('state', {
      build: BUILD,
      seq,
      state,
      archiveFile,
      isUnknown: before?.isUnknown || isUnknown,
    } satisfies StoredState);
    await this._vault.remove(
      (name) => name.startsWith('archive-') && name !== archiveFile,
    );
  }
}

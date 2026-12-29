import { createHash } from 'node:crypto';
import { CURRENT_SCHEMA_VERSION } from '@sp/shared-schema';
import { isAboutTasks } from '../../../src/app/op-log/encryption/task-texts.util';
import {
  FULL_STATE_OP_TYPES,
  Operation,
  VectorClock,
} from '../../../src/app/op-log/core/operation.types';
import { KNOWN_ACTION_TYPES } from '../../../src/app/op-log/core/action-types.enum';
import { isLwwUpdateActionType } from '../../../src/app/op-log/core/lww-update-action-types';
import { AppHost, SavedState } from './app-host';
import { Told, whatChanged } from './told';
import { readOpen, removeAll, Vault, writeOpen } from './vault';
import { Got, Secrets, StopError, Wire } from './wire';

/** Save again when this many changes have come in since. In between, the log itself is enough. */
const SAVE_EVERY = Number(process.env['MCP_SAVE_EVERY'] ?? 25);
const MAX_TRIES = 5;
const REPEAT_WINDOW_MS = 120_000;
const MAX_TURN_MS = 30_000;

interface StoredState {
  seq: number;
  /** The app's start state that it goes back to. */
  startSeq: number;
  state: SavedState;
  /** The archive is a file of its own, as most calls don't need it. */
  archiveFile: string;
}
/** What an app leaves: the tasks at one point of the log, without anything with a login in it. */
interface Start {
  seq: number;
  state: Record<string, unknown>;
  clock: VectorClock;
  importAuthor?: string;
  timeZone: string;
}
const REPLACED =
  'All data was replaced on a device, by an import, a repair or a new password. The person has to ' +
  'open an up-to-date app once before you can read or change anything.';
const BEHIND =
  'Something newer was changed on a device with another version of the app, and this answer does ' +
  'not show it. Say so. It will be there once an up-to-date app was open.';
const BLOCKED =
  'Nothing was changed. A device with another version of the app has changed the same thing, and ' +
  'that can not be read yet. The person has to open an up-to-date app once, then try again.';
const PARTLY =
  'The rest was changed on a device with another version of the app, and that can not be read ' +
  'until an up-to-date app was open. ';
const BUSY =
  'Nothing was changed. Other devices keep changing the same thing. Try again.';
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
  name: string;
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
    // Whatever hangs in the app's code must not keep everybody else waiting.
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => {
      timer = setTimeout(() => no(new Error('The call took too long')), MAX_TURN_MS);
    });
    try {
      return await Promise.race([work(host), late]);
    } finally {
      clearTimeout(timer);
      host.destroy();
    }
  });
  turn = run.catch(() => undefined);
  return run;
};

/** Nothing of a person stays in it between two calls. */
export class Account {
  private _last: Promise<unknown> = Promise.resolve();

  /** One call of the assistant. Calls of the same connection wait for each other. */
  call(vault: Vault, tool: Tool, args: Record<string, unknown>): Promise<unknown> {
    const run = this._last.then(() => this._call(vault, tool, args));
    this._last = run.catch(() => undefined);
    return run;
  }

  /** The connection broke before the answer was sent: the same call again is a repeat. */
  notHeard(vault: Vault): Promise<void> {
    const run = this._last.then(async () => {
      const journal = await vault.read<Journal>('journal');
      if (journal) await vault.write('journal', { ...journal, isHeard: false });
      const told = await vault.read<Told>('told');
      if (told?.before) await vault.write('told', told.before);
    });
    this._last = run.catch(() => undefined);
    return run;
  }

  private async _call(
    vault: Vault,
    tool: Tool,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const secrets = await vault.read<Secrets>('secrets');
    const { taskSalt } = (await readOpen(vault.link)) ?? {};
    if (!secrets || !taskSalt) throw new StopError('Unknown connection.');
    const keys = new Map<string, Promise<Buffer | undefined>>();
    const keyOf = (salt: string): Promise<Buffer | undefined> => {
      const key = keys.get(salt) ?? vault.key(salt);
      keys.set(salt, key);
      return key;
    };
    const wire = new Wire(secrets, keyOf, taskSalt);
    const call = createHash('sha256')
      .update(JSON.stringify([tool.name, args]))
      .digest('hex');
    let wasBehind = false;
    try {
      for (let i = 0; i < MAX_TRIES; i++) {
        const done = await this._try(vault, secrets, wire, tool, args, call);
        if ('answer' in done) return done.answer;
        wasBehind = done.isBehind;
      }
      throw new StopError(wasBehind ? BLOCKED : BUSY);
    } finally {
      for (const key of keys.values()) (await key.catch(() => undefined))?.fill(0);
      secrets.syncToken = '';
    }
  }

  /** What is kept, or what an app has left if that is newer or the kept one can't go on. */
  private async _base(
    vault: Vault,
  ): Promise<{ stored: StoredState; archive?: unknown; timeZone?: string }> {
    const { startSeq } = (await readOpen(vault.link)) ?? {};
    const stored = await vault.read<StoredState>('state');
    if (startSeq === undefined)
      throw new StopError('The app has to be open once before you can read anything.');
    if (stored && stored.startSeq === startSeq) return { stored };
    const start = await vault.start<Start>(startSeq);
    const { archiveYoung, archiveOld, ...data } = start.state;
    return {
      stored: {
        seq: startSeq,
        startSeq,
        state: { data, clock: start.clock, importAuthor: start.importAuthor },
        archiveFile: '',
      },
      archive: { archiveYoung, archiveOld },
      timeZone: start.timeZone,
    };
  }

  /** Leaves out what can't be read. `isBehind`: something of the tasks is missing then. */
  private async _news(
    vault: Vault,
    wire: Wire,
    since: number,
  ): Promise<{ got: Got[]; seq: number; isBehind: boolean }> {
    const { ops, seq, isGap } = await wire.download(since);
    // The server lost something, or all was replaced: only an app has what there is now.
    if (isGap || ops.some(({ op }) => FULL_STATE_OP_TYPES.has(op.opType))) {
      const open = await readOpen(vault.link);
      if (open) await writeOpen(vault.link, { ...open, isStartUsedUp: true });
      throw new StopError(REPLACED);
    }
    // A newer app may write in a way this code can't read. Then it must not guess.
    if (ops.some(({ op }) => op.schemaVersion > CURRENT_SCHEMA_VERSION))
      throw new StopError(
        'A newer app version is in use. The server has to be updated first.',
      );
    return {
      got: ops,
      seq,
      isBehind: ops.some(
        ({ op, isClosed }) =>
          isAboutTasks(op) &&
          (isClosed ||
            (!KNOWN_ACTION_TYPES.has(op.actionType) &&
              !isLwwUpdateActionType(op.actionType))),
      ),
    };
  }

  /** No answer if somebody else was faster: then the whole call runs again on what is new. */
  private async _try(
    vault: Vault,
    secrets: Secrets,
    wire: Wire,
    tool: Tool,
    args: Record<string, unknown>,
    call: string,
  ): Promise<{ answer: unknown } | { isBehind: boolean }> {
    const { stored, archive, timeZone } = await this._base(vault);
    if (timeZone) secrets.timeZone = timeZone;
    const { got, seq, isBehind } = await this._news(vault, wire, stored.seq);
    const journal = await vault.read<Journal>('journal');
    const isRepeat =
      !!tool.isOnceOnly &&
      journal?.call === call &&
      Date.now() - journal.at < REPEAT_WINDOW_MS;
    if (journal && !journal.isDone) {
      const landed = new Set(got.map(({ op }) => op.id));
      const missing = journal.ops.filter((op) => !landed.has(op.id));
      // Nothing of it in the log: it never happened, and the assistant got an error.
      if (missing.length < journal.ops.length) {
        // The rest only if the assistant asks again. Later it could undo newer changes.
        if (missing.length && isRepeat) await this._finish(vault, secrets, wire, journal);
        await vault.write('journal', { ...journal, isDone: true });
        return { isBehind };
      }
    }
    if (isRepeat && journal.isDone && !journal.isHeard) return { answer: journal.answer };

    const told = (await vault.read<Told>('told')) ?? { entries: {} };
    const { made, answer, news } = await alone(secrets, async (host) => {
      host.load(stored.state, () =>
        archive ? Promise.resolve(archive) : vault.read(stored.archiveFile),
      );
      await host.apply(got);
      if (!isBehind && (archive || got.length >= SAVE_EVERY)) {
        if (timeZone) await vault.write('secrets', secrets);
        await this._save(vault, host, seq, stored, archive);
      }
      const changed = whatChanged(host, told);
      const result = await host.run(tool, args);
      if (tool.isWrite) changed.remember(tool.name, args, result);
      return {
        made: tool.isWrite ? [...host.made] : [],
        answer: {
          ...(result as object),
          ...changed.about,
          ...(isBehind ? { hasNewerChanges: BEHIND } : {}),
        },
        news: changed,
      };
    });
    if (
      made.length &&
      !(await this._send(vault, secrets, wire, made, seq, {
        call,
        at: Date.now(),
        ops: made,
        answer,
        isDone: false,
      }))
    )
      return { isBehind };
    if (news.isNew)
      await vault.write('told', {
        ...news.told,
        before: told.before ? { entries: told.entries } : told,
      });
    return { answer };
  }

  /** True if everything is in the log, false if nothing is. */
  private async _send(
    vault: Vault,
    secrets: Secrets,
    wire: Wire,
    made: Operation[],
    seq: number,
    journal: Journal,
  ): Promise<boolean> {
    await vault.write('journal', journal);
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
        await this._finish(vault, secrets, wire, journal);
        break;
      }
    }
    await vault.write('journal', { ...journal, isDone: true, isHeard: true });
    return true;
  }

  /** Part of a call is in the log and part was refused: do the rest again on top of what is new. */
  private async _finish(
    vault: Vault,
    secrets: Secrets,
    wire: Wire,
    journal: Journal,
  ): Promise<void> {
    let missing = journal.ops;
    const done: Operation[] = [];
    let wasBehind = false;
    for (let i = 0; i < MAX_TRIES; i++) {
      const { stored, archive } = await this._base(vault);
      const { got, seq, isBehind } = await this._news(vault, wire, stored.seq);
      wasBehind = isBehind;
      const landed = new Set(got.map(({ op }) => op.id));
      done.push(...missing.filter((op) => landed.has(op.id)));
      missing = missing.filter((op) => !landed.has(op.id));
      if (!missing.length) return;
      const again = await alone(secrets, async (host) => {
        host.load(stored.state, () =>
          archive ? Promise.resolve(archive) : vault.read(stored.archiveFile),
        );
        await host.apply(got);
        await host.redo(missing);
        return [...host.made];
      });
      await vault.write('journal', { ...journal, ops: [...done, ...again] });
      for (let k = 0; k < again.length; k += 100)
        await wire.upload(again.slice(k, k + 100), seq);
      missing = again;
    }
    throw new StopError(
      `Only part of the change went through. ${wasBehind ? PARTLY : ''}Look before trying again.`,
    );
  }

  private async _save(
    vault: Vault,
    host: AppHost,
    seq: number,
    { archiveFile: before, startSeq }: StoredState,
    started: unknown,
  ): Promise<void> {
    const { state, archive } = host.save();
    const archiveFile = archive || started ? `archive-${seq}` : before;
    if (archive || started) await vault.write(archiveFile, archive ?? started);
    await vault.write('state', {
      seq,
      startSeq,
      state,
      archiveFile,
    } satisfies StoredState);
    await removeAll(
      vault.link,
      (name) => name.startsWith('archive-') && name !== archiveFile,
    );
  }
}

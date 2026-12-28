import { computed, Injectable, signal } from '@angular/core';
import { isOwnSalt, saltOfCiphertext } from '@sp/sync-core';
import { AssistantLinksConfig } from '../../features/config/global-config.model';
import { SyncOperation } from '../sync-providers/provider.interface';
import { isFullStateOpType } from '../core/operation.types';
import { isAboutTasks, isTaskText } from './task-texts.util';

/** What this device knows about the salts of others. Only kept while an assistant is connected. */
const STORE_KEY = 'sp-assistant-salts';
interface Known {
  /** Salts of older versions with nothing but tasks behind them so far. */
  tasks: string[];
  /** Salts of older versions that have locked something else, too. */
  closed: string[];
  /** The newest change of the tasks that an assistant's server can't open on its own. */
  needsStartFrom: number;
  /** Why, for the trial's count. */
  why?: string;
  /** This device has sent one of these itself, and doesn't know its number yet. */
  isOwnClosed?: boolean;
}

const load = (): Known => ({
  tasks: [],
  closed: [],
  needsStartFrom: 0,
  ...(JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Known | null),
});

/**
 * Which salt goes in front of the tasks while an assistant is connected, and which finished keys
 * and start states its server needs. It holds no key and no text.
 */
@Injectable({ providedIn: 'root' })
export class TaskTextsService {
  readonly links = signal<AssistantLinksConfig | null>(null);
  readonly salt = computed(() => this.links()?.taskSalt);
  readonly known = signal<Known>(load());

  forget(): void {
    localStorage.removeItem(STORE_KEY);
    this.known.set(load());
  }

  /** After reading changes of others: `locked` as they came, `open` the same ones readable. */
  note(
    locked: { serverSeq: number; op: SyncOperation }[],
    open: SyncOperation[],
    isAlways = false,
  ): void {
    const salt = this.salt();
    if (!salt && !isAlways) return;
    const { tasks, closed, needsStartFrom } = this.known();
    const next = { tasks: new Set(tasks), closed: new Set(closed), needsStartFrom };
    const ofTasks: [seq: number, salt: string | undefined, why: string][] = [];
    let why: string | undefined;
    locked.forEach(({ serverSeq, op }, i) => {
      const own =
        typeof op.payload === 'string' ? saltOfCiphertext(op.payload) : undefined;
      if (own === salt || !op.isPayloadEncrypted) return;
      const isOpen = isTaskText(open[i]);
      const isMarked = !own || isOwnSalt(own);
      if (!isMarked) next[isOpen ? 'tasks' : 'closed'].add(own);
      if (isAboutTasks(op))
        ofTasks.push([
          serverSeq,
          isMarked || !isOpen ? undefined : own,
          isFullStateOpType(op.opType)
            ? 'all replaced'
            : isOpen
              ? 'a change of tasks with another salt'
              : 'a setting beside a private one',
        ]);
    });
    // Its tasks from before may not have been opened yet, and now their key stays here.
    for (const own of next.closed)
      if (next.tasks.delete(own))
        next.needsStartFrom = Math.max(
          next.needsStartFrom,
          ...locked.map((l) => l.serverSeq),
        );
    for (const [seq, own, reason] of ofTasks)
      if (!own || next.closed.has(own)) {
        next.needsStartFrom = Math.max(next.needsStartFrom, seq);
        why = own ? 'an older version mixes tasks and logins' : reason;
      }
    this._keep({
      ...this.known(),
      tasks: [...next.tasks],
      closed: [...next.closed],
      needsStartFrom: next.needsStartFrom,
      why: why ?? this.known().why,
    });
  }

  /** Before this device sends something: is it about the tasks, but not for the server? */
  noteOwn(isClosed: boolean): void {
    if (isClosed && this.salt())
      this._keep({
        ...this.known(),
        isOwnClosed: true,
        why: 'a setting beside a private one',
      });
  }

  /** The servers have a start state with it now. */
  startIsLeft(): void {
    this._keep({ ...this.known(), isOwnClosed: undefined });
  }

  /** This device has replaced the whole state. */
  noteReplaced(serverSeq: number): void {
    if (this.salt())
      this._keep({
        ...this.known(),
        needsStartFrom: Math.max(this.known().needsStartFrom, serverSeq),
        why: 'all replaced',
      });
  }

  private _keep(known: Known): void {
    if (JSON.stringify(known) === JSON.stringify(this.known())) return;
    localStorage.setItem(STORE_KEY, JSON.stringify(known));
    this.known.set(known);
  }
}

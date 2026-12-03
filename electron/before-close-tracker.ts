import { randomUUID } from 'node:crypto';
import { BeforeCloseRequest } from './shared-with-frontend/before-close.model';

/** Registrations survive cancellation; acknowledgments belong to one attempt. */
export class BeforeCloseTracker {
  private readonly _registered = new Set<string>();
  private _pending = new Set<string>();
  private _attemptId: string | undefined;

  register(id: string): void {
    this._registered.add(id);
    if (this._attemptId) this._pending.add(id);
  }

  unregister(id: string): void {
    this._registered.delete(id);
    this._pending.delete(id);
  }

  reset(): void {
    this._attemptId = undefined;
    this._pending.clear();
  }

  begin(): BeforeCloseRequest {
    if (!this._attemptId) {
      this._attemptId = randomUUID();
      this._pending = new Set(this._registered);
    }
    return this.request!;
  }

  done(id: string, attemptId: string): boolean {
    if (!this._attemptId || attemptId !== this._attemptId) return false;
    return this._pending.delete(id);
  }

  get request(): BeforeCloseRequest | undefined {
    return this._attemptId
      ? { attemptId: this._attemptId, ids: [...this._pending] }
      : undefined;
  }
}

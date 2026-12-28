import { encryptBatch, newTaskSalt, setArgon2ParamsForTesting } from '@sp/sync-core';
import { ActionType } from '../core/action-types.enum';
import { SyncOperation } from '../sync-providers/provider.interface';
import { TaskTextsService } from './task-texts.service';

describe('TaskTextsService', () => {
  const OLD_1 = newTaskSalt();
  const OLD_2 = newTaskSalt();
  const TASK = newTaskSalt();
  let texts: TaskTextsService;

  beforeAll(() => setArgon2ParamsForTesting({ memorySize: 8, iterations: 1 }));
  afterAll(() => setArgon2ParamsForTesting());
  beforeEach(() => {
    localStorage.removeItem('sp-assistant-salts');
    texts = new TaskTextsService();
    texts.links.set({ v: 1, n: 1, taskSalt: TASK, links: {} });
  });
  afterEach(() => localStorage.removeItem('sp-assistant-salts'));

  const op = (more: object): SyncOperation =>
    ({
      opType: 'UPD',
      actionType: ActionType.TASK_SHARED_UPDATE,
      entityType: 'TASK',
      entityId: 't',
      payload: { actionPayload: {}, entityChanges: [] },
      ...more,
    }) as unknown as SyncOperation;
  const LOGIN = {
    actionType: ActionType.ISSUE_PROVIDER_UPDATE,
    entityType: 'ISSUE_PROVIDER',
  };
  const note = async (
    serverSeq: number,
    open: SyncOperation,
    salt?: string,
  ): Promise<void> => {
    const [payload] = await encryptBatch(['x'], 'pw', salt);
    texts.note(
      [{ serverSeq, op: { ...open, payload, isPayloadEncrypted: true } }],
      [open],
    );
  };

  it('finds the salts of older versions that only have tasks behind them', async () => {
    await note(1, op({}), OLD_1);
    await note(2, op({}), TASK);
    await note(3, op(LOGIN), OLD_2);
    expect(texts.known().tasks).toEqual([OLD_1]);
    expect(texts.known().closed).toEqual([OLD_2]);
    expect(texts.known().needsStartFrom).toBe(0);
  });

  it('takes one back when a login follows, and asks for a start state', async () => {
    await note(1, op({}), OLD_1);
    await note(5, op(LOGIN), OLD_1);
    expect(texts.known().tasks).toEqual([]);
    expect(texts.known().closed).toEqual([OLD_1]);
    expect(texts.known().needsStartFrom).toBe(5);
    expect(texts.known().tasks).not.toContain(OLD_1);
    await note(7, op({}), OLD_1);
    expect(texts.known().needsStartFrom).toBe(7);
  });

  it("never offers a device's own salt, even with only a task behind it", async () => {
    await note(3, op({}));
    expect(texts.known().tasks).toEqual([]);
    expect(texts.known().needsStartFrom).toBe(3);
  });

  it('asks for a start state after an import, also after a restart', async () => {
    await note(9, op({ opType: 'SYNC_IMPORT', entityType: 'ALL' }));
    expect(new TaskTextsService().known().needsStartFrom).toBe(9);
  });

  it('keeps nothing while no assistant is connected', async () => {
    texts.links.set(null);
    await note(1, op({}), OLD_1);
    texts.noteOwn(true);
    texts.noteReplaced(4);
    expect(localStorage.getItem('sp-assistant-salts')).toBeNull();
  });
});

import { BoardCfg } from '../../../../features/boards/boards.model';
import { DEFAULT_BOARDS } from '../../../../features/boards/boards.const';
import { BoardsActions } from '../../../../features/boards/store/boards.actions';
import { BoardsState } from '../../../../features/boards/store/boards.reducer';
import { AppDataComplete } from '../../../model/model-config';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { validateFull } from '../../../validation/validation-fn';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

/**
 * #12899: A deletes a view, B renames it afterwards. The newer rename wins, so A
 * has to rebuild the view. Its delete carried only the id, so A stored a view of
 * nothing but an id, which failed the validation after every later sync.
 */
describe('#12899 a view renamed after another device deleted it', () => {
  const view: BoardCfg = DEFAULT_BOARDS[0];
  const { id } = view;
  const renamed: BoardCfg = { ...view, title: 'Renamed' };
  const rename = BoardsActions.updateBoard({ id, updates: { title: 'Renamed' } });

  let harness: SyncFuzzHarness;
  let a: FuzzDevice;
  let b: FuzzDevice;

  const viewOn = async (device: FuzzDevice): Promise<BoardCfg | undefined> =>
    ((await harness.syncedState(device)).boards as BoardsState).boardCfgs.find(
      (cfg) => cfg.id === id,
    );

  const setUp = async (providerId?: SyncProviderId.Dropbox): Promise<void> => {
    harness = await SyncFuzzHarness.create(providerId && { providerId });
    a = await harness.addDevice('A');
    b = await harness.addDevice('B');
    await harness.as(a, () => harness.dispatch(BoardsActions.addBoard({ board: view })));
    await harness.sync(a);
    await harness.sync(b);
  };

  const act = async (
    device: FuzzDevice,
    action: Parameters<SyncFuzzHarness['dispatch']>[0],
  ): Promise<void> => {
    harness.tick();
    await harness.as(device, () => harness.dispatch(action));
  };

  beforeEach(() => (jasmine.DEFAULT_TIMEOUT_INTERVAL = 60000));
  afterEach(() => SyncFuzzHarness.dispose());

  for (const providerId of [SyncProviderId.Dropbox, undefined] as const) {
    for (const first of ['A', 'B'] as const) {
      it(`comes back whole on all devices (${providerId ?? 'SuperSync'}, ${first} syncs first)`, async () => {
        await setUp(providerId);
        await act(a, BoardsActions.removeBoard({ id, board: view }));
        await act(b, rename);

        const order = first === 'A' ? [a, b, a, b] : [b, a, b, a];
        for (const device of order) await harness.sync(device);

        const fresh = await harness.addDevice('N');
        await harness.sync(fresh);
        for (const device of [a, b, fresh]) {
          expect(await viewOn(device))
            .withContext(device.name)
            .toEqual(renamed);
          await harness.restart(device);
          expect(await viewOn(device))
            .withContext(`${device.name} after a restart`)
            .toEqual(renamed);
          expect(
            validateFull((await harness.syncedState(device)) as AppDataComplete).isValid,
          )
            .withContext(`${device.name} is valid`)
            .toBe(true);
        }
        expect(harness.events).toEqual([]);
      });
    }

    // The delete beats the first edit and loses to the second (#10861).
    it(`comes back with both edits around the delete (${providerId ?? 'SuperSync'})`, async () => {
      await setUp(providerId);
      await act(b, BoardsActions.updateBoard({ id, updates: { cols: 1 } }));
      await act(a, BoardsActions.removeBoard({ id, board: view }));
      await act(b, rename);
      for (const device of [b, a, b, a]) await harness.sync(device);

      for (const device of [a, b]) {
        await harness.restart(device);
        expect(await viewOn(device))
          .withContext(device.name)
          .toEqual({ ...renamed, cols: 1 });
      }
      expect(harness.events).toEqual([]);
    });

    for (const first of ['A', 'B'] as const) {
      it(`stays deleted when the delete is newer (${providerId ?? 'SuperSync'}, ${first} syncs first)`, async () => {
        await setUp(providerId);
        await act(b, rename);
        await act(a, BoardsActions.removeBoard({ id, board: view }));

        const order = first === 'A' ? [a, b, a, b] : [b, a, b, a];
        for (const device of order) await harness.sync(device);

        for (const device of [a, b]) {
          expect(await viewOn(device))
            .withContext(device.name)
            .toBeUndefined();
        }
        expect(harness.events).toEqual([]);
      });
    }

    // The devices stay different, but A has no broken view and B keeps its own.
    it(`stays deleted when the delete has only the id, as from a released client (${providerId ?? 'SuperSync'})`, async () => {
      await setUp(providerId);
      await act(a, BoardsActions.removeBoard({ id }));
      await act(b, rename);
      for (const device of [b, a, b, a]) await harness.sync(device);

      expect(await viewOn(a)).toBeUndefined();
      expect(await viewOn(b)).toEqual(renamed);
      expect(harness.events).toEqual([]);
    });
  }
});

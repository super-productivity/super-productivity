import { AppStateSnapshot } from '../../../backup/state-snapshot.service';
import { FuzzStep } from './sync-fuzz-actions';
import { SyncFuzzHarness } from './sync-fuzz-harness';
import { runFuzz } from './sync-fuzz-runner';

// Nested subtasks plan §8 (sync snapshot field lists): an indent or outdent on
// one device while another tracks time on the same subtask keeps the link on
// every device, whichever uploads first. These traces resolve without a
// time-preserving snapshot; a snapshot that wins over an edit reverts a rename
// the same way (sync fuzz README, nest mix), so the link needs no overlay.

interface Tasks {
  entities: Record<string, Record<string, unknown>>;
}

/** The synced `nestedUnderId` of `id` per device, read after the real pipeline ran. */
const captureLinks = (id: string): Record<string, unknown> => {
  const links: Record<string, unknown> = {};
  const original = SyncFuzzHarness.prototype.syncedState;
  spyOn(SyncFuzzHarness.prototype, 'syncedState').and.callFake(async function (
    this: SyncFuzzHarness,
    device,
  ) {
    const state: AppStateSnapshot = await original.call(this, device);
    links[device.name] = (state.task as Tasks).entities[id]?.['nestedUnderId'] ?? null;
    return state;
  });
  return links;
};

describe('nesting crossing time tracking (real sync path)', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  // NEST_SETUP: t1 holds s1, s2 and s3, with s3 nested under s1.
  const cases: { name: string; id: string; edit: FuzzStep['a']; link: string | null }[] =
    [
      { name: 'an indent', id: 's2', edit: ['nestTask', 's2', 's1'], link: 's1' },
      { name: 'an outdent', id: 's3', edit: ['unnestTask', 's3'], link: null },
    ];
  for (const { name, id, edit, link } of cases) {
    for (const first of ['A', 'B']) {
      it(`keeps ${name} beside time tracked on another device (${first} uploads first)`, async () => {
        const other = first === 'A' ? 'B' : 'A';
        const steps: FuzzStep[] = [
          { d: 'A', a: ['track', id, 60_000] },
          { d: 'B', a: edit },
          { d: first, s: 1 },
          { d: other, s: 1 },
          { d: first, s: 1 },
        ];
        const links = captureLinks(id);
        const { failures } = await runFuzz({ steps });
        expect(failures).withContext(JSON.stringify(failures)).toEqual([]);
        expect(Object.keys(links).length).toBeGreaterThan(1);
        for (const [device, value] of Object.entries(links)) {
          expect(value).withContext(device).toBe(link);
        }
      }, 60_000);
    }
  }
});

import { TestBed } from '@angular/core/testing';
import { AppStateSnapshot } from '../../../backup/state-snapshot.service';
import { OperationLogStoreService } from '../../../persistence/operation-log-store.service';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { executeIntent, FuzzStep, fuzzDay } from './sync-fuzz-actions';
import { SyncFuzzHarness } from './sync-fuzz-harness';
import { FuzzFailure, runFuzz } from './sync-fuzz-runner';

interface Entities {
  ids: string[];
  entities: Record<string, Record<string, unknown>>;
}

/** Corrupt only snapshots read by the oracles, after the real pipeline ran. */
const corruptOutcome = (
  corrupt: (state: AppStateSnapshot, device: string) => void,
): void => {
  const original = SyncFuzzHarness.prototype.syncedState;
  spyOn(SyncFuzzHarness.prototype, 'syncedState').and.callFake(async function (
    this: SyncFuzzHarness,
    device,
  ) {
    const state = structuredClone(await original.call(this, device));
    corrupt(state, device.name);
    return state;
  });
};

const removeNote = (state: AppStateSnapshot, id: string): void => {
  const notes = state.note as Entities;
  delete notes.entities[id];
  notes.ids = notes.ids.filter((n) => n !== id);
};

describe('sync fuzz oracle real-path negative controls', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  for (const first of ['A', 'B']) {
    it(`detects a missing newer note edit after an isolated delete (${first} uploads first)`, async () => {
      const steps: FuzzStep[] = [
        { d: 'A', a: ['deleteNote', 'n1'] },
        { d: 'B', a: ['editNote', 'n1', 'content', 'newer'] },
        { d: first, s: 1 },
        { d: first === 'A' ? 'B' : 'A', s: 1 },
      ];
      const kept = await runFuzz({ steps });
      expect(kept.failures).withContext(JSON.stringify(kept.failures)).toEqual([]);
      corruptOutcome((state) => removeNote(state, 'n1'));
      const lost = await runFuzz({ steps });
      expect(lost.failures.map((f) => f.signature)).toContain('lost-entity:note');
    }, 60_000);
  }

  it('runs a trace through the file adapter with the same oracles', async () => {
    const steps: FuzzStep[] = [
      { d: 'A', a: ['editNote', 'n1', 'content', 'newer'] },
      { d: 'A', s: 1 },
      { d: 'B', s: 1 },
    ];
    const kept = await runFuzz({ steps, fileTransport: {} });
    expect(kept.failures).withContext(JSON.stringify(kept.failures)).toEqual([]);
    corruptOutcome((state) => removeNote(state, 'n1'));
    const lost = await runFuzz({ steps, fileTransport: {} });
    expect(lost.failures.map((f) => f.signature)).toContain('lost-entity:note');
  }, 60_000);

  it('answers the conflict dialog file sync opens over unsynced changes', async () => {
    const conflict =
      'sync-error:LocalDataConflictError: Local data conflict: * unsynced changes would be lost';
    const trace = (k?: 'L' | 'R'): FuzzStep[] => [
      { d: 'A', a: ['renameTask', 't1', 'A1'], s: 1 },
      { d: 'B', s: 1 },
      { d: 'A', a: ['forceUpload'] },
      { d: 'B', a: ['renameTask', 't2', 'B1'], s: 1, ...(k ? { k } : {}) },
    ];
    const signatures = async (k?: 'L' | 'R'): Promise<string[]> =>
      (await runFuzz({ steps: trace(k), fileTransport: {} })).failures.map(
        (f) => f.signature,
      );
    expect(await signatures()).toContain(conflict);
    expect(await signatures('R')).toEqual([]);
    expect(await signatures('L')).toEqual([]);
    const answered = await runFuzz({ steps: trace('R'), fileTransport: {} });
    expect(answered.answeredConflicts).toBe(1);
  }, 60_000);

  it('marks a list difference as order-only until one device differs in members', async () => {
    const noteIds = async (): Promise<FuzzFailure | undefined> =>
      (await runFuzz({ steps: [] })).failures.find(
        (f) => f.signature === 'divergence:.note.ids.*',
      );
    let swapsMember = false;
    corruptOutcome((state, device) => {
      const ids = (state.note as Entities).ids;
      if (device === 'A') ids.reverse();
      if (device === 'B' && swapsMember) ids[0] = 'not-a-note';
    });
    expect((await noteIds())?.orderOnly).toBeTrue();
    swapsMember = true;
    expect((await noteIds())?.orderOnly).toBeFalse();
  }, 60_000);

  it('reports a moved task that its project does not list, lists twice, or that two projects list', async () => {
    const steps: FuzzStep[] = [
      { d: 'A', a: ['moveTask', 't3', 'p1'], s: 1 },
      { d: 'B', s: 1 },
      { d: 'C', s: 1 },
    ];
    const kept = await runFuzz({ steps });
    expect(kept.steps).toEqual(steps);
    expect(kept.failures).withContext(JSON.stringify(kept.failures)).toEqual([]);

    const projects = (state: AppStateSnapshot): Entities['entities'] =>
      (state.project as Entities).entities;
    let corrupt = (state: AppStateSnapshot): void => {
      projects(state)['p1']['taskIds'] = [];
    };
    corruptOutcome((state) => corrupt(state));
    const unlisted = await runFuzz({ steps });
    expect(unlisted.failures.map((f) => f.signature)).toContain(
      'membership:unlisted-in-own-project',
    );

    corrupt = (state) => {
      projects(state)['p2']['taskIds'] = ['t3'];
      projects(state)['p1']['backlogTaskIds'] = ['t3'];
      projects(state)['INBOX_PROJECT']['taskIds'] = [
        ...(projects(state)['INBOX_PROJECT']['taskIds'] as string[]),
        'gone',
      ];
    };
    const stale = await runFuzz({ steps });
    expect(stale.failures.map((f) => f.signature)).toEqual(
      jasmine.arrayContaining([
        'membership:listed-in-other-project',
        'membership:listed-twice',
        'membership:lists-missing-task',
      ]),
    );
  }, 60_000);

  it('detects a move that reverted', async () => {
    corruptOutcome((state) => {
      (state.task as Entities).entities['t3']['projectId'] = 'INBOX_PROJECT';
    });
    const { failures } = await runFuzz({
      steps: [{ d: 'A', a: ['moveTask', 't3', 'p1'], s: 1 }],
    });
    expect(failures.map((f) => f.signature)).toContain('field-reverted:task.projectId');
  }, 60_000);

  it('creates the other projects and checks membership only in a run that moves tasks', async () => {
    let projectIds: string[] = [];
    corruptOutcome((state) => {
      const projects = state.project as Entities;
      projectIds = projects.ids;
      const inbox = projects.entities['INBOX_PROJECT'];
      inbox['taskIds'] = (inbox['taskIds'] as string[]).filter((id) => id !== 't1');
    });
    const membership = (failures: { signature: string }[]): string[] => [
      ...new Set(
        failures.map((f) => f.signature).filter((s) => s.startsWith('membership:')),
      ),
    ];
    const plain = await runFuzz({
      steps: [{ d: 'A', a: ['renameTask', 't3', 'x'], s: 1 }],
    });
    expect(projectIds).toEqual(['INBOX_PROJECT']);
    expect(membership(plain.failures)).toEqual([]);
    const moved = await runFuzz({
      steps: [{ d: 'A', a: ['moveTask', 't3', 'p2'], s: 1 }],
    });
    expect(projectIds).toEqual(['INBOX_PROJECT', 'p1', 'p2']);
    expect(membership(moved.failures)).toEqual(['membership:unlisted-in-own-project']);
  }, 60_000);

  it('detects a nesting or unnesting that reverted, in a run that alone creates the families', async () => {
    const steps: FuzzStep[] = [
      { d: 'A', a: ['nestTask', 's2', 's1'], s: 1 },
      { d: 'B', a: ['unnestTask', 's3'], s: 1 },
      { d: 'C', a: ['addSubTask', 's11', 't1', 's2'], s: 1 },
      { d: 'A', s: 1 },
      { d: 'B', s: 1 },
    ];
    let tasks: Entities | undefined;
    let reverted: Record<string, unknown> = {};
    corruptOutcome((state) => {
      tasks = state.task as Entities;
      for (const [id, link] of Object.entries(reverted)) {
        tasks.entities[id]['nestedUnderId'] = link;
      }
    });
    // Also the release gate's broken-build check: a client that drops a
    // remote outdent (`nestedUnderId: null`) fails this run with divergence,
    // older-write-won and restart signatures.
    const kept = await runFuzz({ steps });
    expect(kept.steps).toEqual(steps);
    expect(kept.failures).withContext(JSON.stringify(kept.failures)).toEqual([]);
    const nesting = (id: string): unknown => tasks!.entities[id]['nestedUnderId'];
    expect(['s2', 's3', 's11'].map(nesting)).toEqual(['s1', null, 's2']);
    expect(tasks!.entities['t1']['subTaskIds']).toEqual(['s1', 's2', 's3', 's11']);

    const failuresWhenReverting = async (
      links: Record<string, unknown>,
    ): Promise<string[]> => {
      reverted = links;
      const { failures } = await runFuzz({ steps });
      reverted = {};
      return failures
        .filter((f) => f.signature.endsWith(':task.nestedUnderId'))
        .map((f) => `${f.signature} ${f.detail.split('.')[0]}`)
        .sort();
    };
    // s3's link was written twice (NEST_SETUP, then the unnest), so going
    // back to the first write is an older write winning.
    expect(await failuresWhenReverting({ s2: undefined, s3: 's1' })).toEqual([
      'field-reverted:task.nestedUnderId task:s2',
      'older-write-won:task.nestedUnderId task:s3',
    ]);
    // A run reports each signature once, so the added subtask's link is
    // reverted on its own.
    expect(await failuresWhenReverting({ s11: undefined })).toEqual([
      'field-reverted:task.nestedUnderId task:s11',
    ]);

    await runFuzz({ steps: [{ d: 'A', a: ['renameTask', 't3', 'x'], s: 1 }] });
    expect(tasks!.ids).not.toContain('s1');
  }, 60_000);

  it('leaves out the subtask steps that take subtasks along or move time onto a task', async () => {
    const step = (a: FuzzStep['a']): FuzzStep => ({ d: 'A', a });
    const steps: FuzzStep[] = [
      step(['addSubTask', 's11', 't1', null]),
      // Play on a parent starts a subtask instead.
      step(['track', 't1', 1000]),
      // A parent's delete or archive takes its subtasks along.
      step(['deleteTask', 't1']),
      step(['doneTask', 't1', true]),
      step(['archiveTask', 't1']),
      // t3's last subtask copies its time onto t3 when deleted.
      step(['deleteTask', 's4']),
      step(['deleteTask', 's5']),
      // A first subtask takes over its parent's time.
      step(['track', 't2', 1000]),
      step(['addSubTask', 's12', 't2', null]),
    ];
    const { steps: executed } = await runFuzz({ steps });
    expect(executed).toEqual([steps[0], steps[3], steps[5], steps[7]]);
  }, 60_000);

  it('tracks a subtask as starting it does: planned for today unless its parent is', async () => {
    let tasks: Entities | undefined;
    corruptOutcome((state) => {
      tasks = state.task as Entities;
    });
    const steps: FuzzStep[] = [
      { d: 'A', a: ['track', 's1', 2000] },
      { d: 'A', a: ['track', 's4', 3000], s: 1 },
      { d: 'B', a: ['addSubTask', 's11', 't1', null], s: 1 },
    ];
    const { failures } = await runFuzz({ steps });
    expect(failures).withContext(JSON.stringify(failures)).toEqual([]);
    const day = fuzzDay();
    const of = (id: string): unknown[] => [
      tasks!.entities[id]['dueDay'],
      tasks!.entities[id]['timeSpent'],
    ];
    // t1 is in Today (SETUP_INTENTS), t3 is not.
    expect(of('s1')).toEqual([undefined, 2000]);
    expect(of('t1')).toEqual([day, 2000]);
    expect(of('s4')).toEqual([day, 3000]);
    expect(of('t3')).toEqual([undefined, 3000]);
  }, 60_000);

  it('checks supplied creation values without treating defaults as user edits', async () => {
    expect((await runFuzz({ steps: [] })).failures).toEqual([]);
    corruptOutcome((state) => {
      (state.task as Entities).entities['t1']['title'] = 'corrupted';
      (state.task as Entities).entities['t1']['dueDay'] = undefined;
      (state.note as Entities).entities['n1']['content'] = 'corrupted';
      (state.simpleCounter as Entities).entities['h1']['title'] = 'corrupted';
    });
    const { failures } = await runFuzz({ steps: [] });
    expect(failures.map((f) => f.signature)).toEqual(
      jasmine.arrayContaining([
        'field-reverted:task.title',
        'field-reverted:task.dueDay',
        'field-reverted:note.content',
        'field-reverted:habit.title',
      ]),
    );
  }, 60_000);

  it('records implicit reopen and planning writes at their own op times', async () => {
    const harness = await SyncFuzzHarness.create();
    const a = await harness.addDevice('A');
    await harness.as(a, async () => {
      await executeIntent(harness, ['addTask', 't1', 'P']);
      await executeIntent(harness, ['doneTask', 't1', true]);
      const store = TestBed.inject(OperationLogStoreService);
      const before = await store.getLastSeq();
      const writes = await executeIntent(harness, ['track', 't1', 1000]);
      const ops = (await store.getOpsAfterSeq(before)).map((e) => e.op);
      const reopen = ops.find(
        (op) => op.actionType === TaskSharedActions.updateTask.type,
      )!;
      const plan = ops.find(
        (op) => op.actionType === TaskSharedActions.planTasksForToday.type,
      )!;
      expect(writes).toEqual(
        jasmine.arrayContaining([
          jasmine.objectContaining({
            field: 'isDone',
            value: false,
            time: reopen.timestamp,
          }),
          jasmine.objectContaining({
            field: 'dueDay',
            value: fuzzDay(),
            time: plan.timestamp,
          }),
        ]),
      );
      expect(reopen.timestamp).toBeLessThan(plan.timestamp);
      expect(plan.timestamp).toBeLessThan(ops[ops.length - 1].timestamp);
      // Tracking it again changes neither field.
      expect(await executeIntent(harness, ['track', 't1', 1000])).toEqual([]);
    });
  }, 60_000);

  it('detects a lost implicit due day after tracking an unscheduled task', async () => {
    const steps: FuzzStep[] = [{ d: 'B', a: ['track', 't3', 1000], s: 1 }];
    expect((await runFuzz({ steps })).failures).toEqual([]);
    corruptOutcome((state) => {
      (state.task as Entities).entities['t3']['dueDay'] = undefined;
    });
    const { failures } = await runFuzz({ steps });
    expect(failures.map((f) => f.signature)).toContain('older-write-won:task.dueDay');
  }, 60_000);

  it('accepts a rename crossing a tracked auto-plan, but not invented content', async () => {
    const steps: FuzzStep[] = [
      { d: 'B', a: ['renameTask', 't3', 'newer title'] },
      { d: 'C', a: ['track', 't3', 1000] },
      { d: 'B', s: 1 },
      { d: 'C', s: 1 },
    ];
    const kept = await runFuzz({ steps });
    // The rename and the timer's auto-plan now commute (#12050): no
    // whole-entity winner and no Today-order divergence any more.
    expect(kept.failures).withContext(JSON.stringify(kept.failures)).toEqual([]);
    corruptOutcome((state) => {
      (state.task as Entities).entities['t3']['title'] = 'never supplied';
    });
    const { failures } = await runFuzz({ steps });
    expect(failures.map((f) => f.signature)).toContain('field-unwritten:task.title');
  }, 60_000);

  it('accepts an unscheduled baseline carried by the newer whole-entity rename', async () => {
    const steps: FuzzStep[] = [
      { d: 'B', a: ['track', 't3', 1000] },
      { d: 'C', a: ['renameTask', 't3', 'newer'] },
      { d: 'B', s: 1 },
      { d: 'C', s: 1 },
    ];
    const { failures } = await runFuzz({ steps });
    expect(failures).withContext(JSON.stringify(failures)).toEqual([]);
  }, 60_000);

  it('also recognizes an imported unscheduled baseline in a whole-entity winner', async () => {
    const { failures } = await runFuzz({
      steps: [
        { d: 'A', a: ['forceUpload'] },
        { d: 'B', s: 1, k: 'R' },
        { d: 'C', s: 1, k: 'R' },
        { d: 'B', a: ['track', 't3', 1000] },
        { d: 'C', a: ['renameTask', 't3', 'newer'] },
        { d: 'B', s: 1 },
        { d: 'C', s: 1 },
      ],
    });
    expect(failures).withContext(JSON.stringify(failures)).toEqual([]);
  }, 60_000);

  it('does not let a supplied baseline excuse an isolated lost note edit', async () => {
    const steps: FuzzStep[] = [
      { d: 'A', a: ['editNote', 'n1', 'content', 'edited'], s: 1 },
    ];
    expect((await runFuzz({ steps })).failures).toEqual([]);
    corruptOutcome((state) => {
      (state.note as Entities).entities['n1']['content'] = 'n1';
    });
    const { failures } = await runFuzz({ steps });
    expect(failures.map((f) => f.signature)).toContain('older-write-won:note.content');
  }, 60_000);

  for (const first of ['A', 'B']) {
    for (const conflict of ['content', 'delete'] as const) {
      it(`rejects lost note content in a ${conflict} crossing (${first} uploads first)`, async () => {
        const steps: FuzzStep[] = [
          {
            d: 'A',
            a:
              conflict === 'delete'
                ? ['deleteNote', 'n1']
                : ['editNote', 'n1', 'content', 'A content'],
          },
          { d: 'B', a: ['editNote', 'n1', 'content', 'B content'] },
          { d: first, s: 1 },
          { d: first === 'A' ? 'B' : 'A', s: 1 },
        ];
        expect((await runFuzz({ steps })).failures).toEqual([]);
        corruptOutcome((state) => {
          (state.note as Entities).entities['n1']['content'] = 'n1';
        });
        const { failures } = await runFuzz({ steps });
        expect(failures.map((f) => f.signature)).toContain(
          'older-write-won:note.content',
        );
      }, 60_000);
    }
  }

  for (const context of ['P', 'T'] as const) {
    it(`checks an isolated note edit after a completed ${context} reorder`, async () => {
      const steps: FuzzStep[] = [];
      if (context === 'T') steps.push({ d: 'A', a: ['addNote', 'n4', 'T'], s: 1 });
      steps.push(
        { d: 'A', a: ['reorderNotes', context, 0, 1], s: 1 },
        { d: 'A', a: ['editNote', 'n1', 'content', 'after reorder'], s: 1 },
      );
      const kept = await runFuzz({ steps });
      expect(kept.steps.some((step) => step.a?.[0] === 'reorderNotes')).toBeTrue();
      expect(kept.failures).toEqual([]);
      corruptOutcome((state) => {
        (state.note as Entities).entities['n1']['content'] = 'n1';
      });
      const { failures } = await runFuzz({ steps });
      expect(failures.map((f) => f.signature)).toContain('older-write-won:note.content');
    }, 60_000);
  }

  it('records archive scheduling clears, including against imported content', async () => {
    const steps: FuzzStep[] = [
      { d: 'A', a: ['doneTask', 't1', true] },
      { d: 'A', a: ['forceUpload'] },
      { d: 'A', a: ['archiveTask', 't1'], s: 1 },
    ];
    const kept = await runFuzz({ steps });
    expect(kept.failures).withContext(JSON.stringify(kept.failures)).toEqual([]);
    corruptOutcome((state) => {
      (state.archiveYoung.task as unknown as Entities).entities['t1']['dueDay'] =
        fuzzDay();
    });
    const { failures } = await runFuzz({ steps });
    expect(failures.map((f) => f.signature)).toContain('older-write-won:task.dueDay');
  }, 60_000);

  it('retains scheduling clears from both concurrent archives', async () => {
    const { failures } = await runFuzz({
      steps: [
        { d: 'A', a: ['doneTask', 't1', true], s: 1 },
        { d: 'B', s: 1 },
        { d: 'C', s: 1 },
        { d: 'A', a: ['archiveTask', 't1'] },
        { d: 'B', a: ['archiveTask', 't1'] },
        { d: 'A', s: 1 },
        { d: 'B', s: 1 },
      ],
    });
    // Existing archive flush-metadata divergence is not a lost due date.
    expect(failures.map((f) => f.signature).sort())
      .withContext(JSON.stringify(failures))
      .toEqual([
        'divergence:.archiveOld.lastTimeTrackingFlush',
        'divergence:.archiveYoung.lastTimeTrackingFlush',
      ]);
  }, 60_000);

  it('checks the new lifetime after a causal recreation, allowing intentional resets', async () => {
    const steps: FuzzStep[] = [
      { d: 'A', a: ['track', 't1', 1000] },
      { d: 'A', a: ['editTaskNotes', 't1', 'old lifetime'] },
      { d: 'A', a: ['forceUpload'] },
      { d: 'A', a: ['deleteTask', 't1'], s: 1 },
      { d: 'A', a: ['addTask', 't1', 'P'], s: 1 },
    ];
    const kept = await runFuzz({ steps });
    expect(kept.failures).withContext(JSON.stringify(kept.failures)).toEqual([]);
    corruptOutcome((state) => {
      delete (state.task as Entities).entities['t1'];
      (state.task as Entities).ids = (state.task as Entities).ids.filter(
        (id) => id !== 't1',
      );
    });
    const { failures } = await runFuzz({ steps });
    expect(failures.map((f) => f.signature)).toContain('lost-entity:task');
  }, 60_000);

  it('allows import to discard old/concurrent work but checks retained creation and edits', async () => {
    const steps: FuzzStep[] = [
      { d: 'A', a: ['exportBackup', 'before'] },
      { d: 'A', a: ['addNote', 'old', 'P'], s: 1 },
      { d: 'B', a: ['editNote', 'n1', 'content', 'discarded'] },
      { d: 'A', a: ['importBackup', 'before'], s: 1, k: 'L' },
      { d: 'B', s: 1, k: 'R' },
      { d: 'B', a: ['addNote', 'after', 'P'], s: 1 },
      { d: 'B', a: ['editNote', 'n1', 'content', 'retained'], s: 1 },
    ];
    const kept = await runFuzz({ steps });
    expect(kept.failures).withContext(JSON.stringify(kept.failures)).toEqual([]);
    let missing = 'after';
    corruptOutcome((state) => removeNote(state, missing));
    for (const id of ['after', 'n1']) {
      missing = id;
      const { failures } = await runFuzz({ steps });
      expect(failures).toContain(
        jasmine.objectContaining({
          signature: 'lost-entity:note',
          detail: `note:${id} was never deleted`,
        }),
      );
    }
  }, 60_000);
});

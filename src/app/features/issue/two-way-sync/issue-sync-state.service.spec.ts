import { TestBed } from '@angular/core/testing';
import { IssueSyncPushRequest, IssueSyncStateService } from './issue-sync-state.service';

describe('IssueSyncStateService', () => {
  let service: IssueSyncStateService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(IssueSyncStateService);
  });

  it('records and clears a failure per task', () => {
    service.reportFailure('a', { msgKey: 'KEY' });
    service.reportFailure('b', { text: 'offline' });
    expect(service.failures().get('a')).toEqual({ msgKey: 'KEY' });
    service.clearFailure('a');
    expect(service.failures().has('a')).toBeFalse();
    expect(service.failures().has('b')).toBeTrue();
  });

  it('rebuilds "missing" for the polled tasks only', () => {
    service.setMissing(['a', 'b'], ['a']);
    service.setMissing(['c'], ['c']);
    expect([...service.missingTaskIds()].sort()).toEqual(['a', 'c']);

    service.setMissing(['a', 'b'], []);
    expect([...service.missingTaskIds()]).toEqual(['c']);
  });

  it('drops the failure of a task that went missing', () => {
    service.reportFailure('a', { text: 'x' });
    service.setMissing(['a'], ['a']);
    expect(service.failures().has('a')).toBeFalse();
  });

  it('keeps the same set when nothing changed', () => {
    service.setMissing(['a'], ['a']);
    const before = service.missingTaskIds();
    service.setMissing(['a'], ['a']);
    expect(service.missingTaskIds()).toBe(before);
  });

  it('keeps the unsent edits of a task until they are replaced', () => {
    expect(service.getUnsentEdits('a', {})).toEqual({});
    service.setUnsentEdits('a', { due: undefined }, {});
    expect('due' in service.getUnsentEdits('a', {})).toBeTrue();
    expect(service.getUnsentEdits('b', {})).toEqual({});
    service.setUnsentEdits('a', {}, {});
    expect('due' in service.getUnsentEdits('a', {})).toBeFalse();
  });

  it('leaves out an unsent edit once the baseline of its field moved', () => {
    const edits = { due: '2026-09-25', dtstart: undefined };
    service.setUnsentEdits('a', edits, { due: undefined, dtstart: '2026-09-20' });

    expect(service.getUnsentEdits('a', { dtstart: '2026-09-20' })).toEqual(edits);
    expect(Object.keys(service.getUnsentEdits('a', { dtstart: '2026-09-21' }))).toEqual([
      'due',
    ]);
  });

  it('emits push requests', () => {
    const requests: IssueSyncPushRequest[] = [];
    service.pushRequests$.subscribe((r) => requests.push(r));
    service.requestPush('a', true);
    expect(requests).toEqual([{ taskId: 'a', isSilent: true }]);
  });
});

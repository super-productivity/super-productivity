import { DEFAULT_TASK, Task } from '../tasks/task.model';
import {
  getNewestRepeatInstance,
  isRepeatInstanceFinishedEarly,
} from './get-newest-repeat-instance.util';

describe('getNewestRepeatInstance', () => {
  const TODAY = '2026-06-15';
  const copy = (day: string, isDone = false): Task => ({
    ...DEFAULT_TASK,
    id: `rpt_cfg_${day}`,
    title: day,
    projectId: '',
    repeatCfgId: 'cfg',
    created: new Date(`${day}T12:00:00`).getTime(),
    isDone,
  });

  it('returns the copy with the latest day', () => {
    const newest = copy('2026-06-15');
    expect(getNewestRepeatInstance([copy('2026-06-14', true), newest], TODAY)).toBe(
      newest,
    );
    expect(getNewestRepeatInstance([], TODAY)).toBeUndefined();
  });

  it('passes over a copy finished before its day (#8452)', () => {
    const current = copy('2026-06-15');
    const early = copy('2026-06-16', true);
    expect(getNewestRepeatInstance([current, early], TODAY)).toBe(current);
    expect(getNewestRepeatInstance([current, early], '2026-06-16')).toBe(early);
    expect(getNewestRepeatInstance([early], TODAY)).toBe(early);
  });

  it('takes an open future copy as any other', () => {
    expect(isRepeatInstanceFinishedEarly(copy('2026-06-16'), TODAY)).toBe(false);
    expect(isRepeatInstanceFinishedEarly(copy('2026-06-15', true), TODAY)).toBe(false);
  });
});

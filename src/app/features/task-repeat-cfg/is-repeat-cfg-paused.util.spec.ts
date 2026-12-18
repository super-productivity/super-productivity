import { isRepeatCfgPaused, withPauseAsOf } from './is-repeat-cfg-paused.util';

describe('isRepeatCfgPaused', () => {
  const RESUME = '2026-01-06';

  it('is never paused when isPaused is false, even with a left-over resume day', () => {
    expect(isRepeatCfgPaused({ isPaused: false }, '2026-01-01')).toBe(false);
    expect(
      isRepeatCfgPaused({ isPaused: false, resumeOnDay: RESUME }, '2026-01-01'),
    ).toBe(false);
  });

  it('stays paused without a resume day', () => {
    expect(isRepeatCfgPaused({ isPaused: true }, '2099-12-31')).toBe(true);
  });

  describe('paused until a day', () => {
    const cfg = { isPaused: true, resumeOnDay: RESUME };

    it('is paused on the days before the resume day', () => {
      expect(isRepeatCfgPaused(cfg, '2025-12-22')).toBe(true);
      expect(isRepeatCfgPaused(cfg, '2026-01-05')).toBe(true);
    });

    it('runs again from the resume day on', () => {
      expect(isRepeatCfgPaused(cfg, RESUME)).toBe(false);
      expect(isRepeatCfgPaused(cfg, '2026-02-01')).toBe(false);
    });

    it('drops an occurrence that fell into the pause once it is over (no backfill)', () => {
      expect(isRepeatCfgPaused(cfg, '2026-01-02', RESUME)).toBe(true);
      expect(isRepeatCfgPaused(cfg, '2026-01-05', '2026-01-08')).toBe(true);
    });

    it('allows an occurrence on or after the resume day', () => {
      expect(isRepeatCfgPaused(cfg, RESUME, '2026-01-08')).toBe(false);
      expect(isRepeatCfgPaused(cfg, '2026-01-07', '2026-01-08')).toBe(false);
    });

    it('keeps everything paused while today is before the resume day', () => {
      expect(isRepeatCfgPaused(cfg, '2026-01-10', '2026-01-05')).toBe(true);
    });

    it('adds the due copy of an after-completion schedule once the pause is over', () => {
      const afterCompletion = { ...cfg, repeatFromCompletionDate: true };
      expect(isRepeatCfgPaused(afterCompletion, '2026-01-02', RESUME)).toBe(false);
      expect(isRepeatCfgPaused(afterCompletion, '2026-01-02', '2026-01-05')).toBe(true);
    });
  });
});

describe('withPauseAsOf', () => {
  const cfg = { id: 'a', isPaused: true, resumeOnDay: '2026-01-06' };

  it('keeps the same object while the stored value is right', () => {
    expect(withPauseAsOf(cfg, '2026-01-05')).toBe(cfg);
    const running = { id: 'b', isPaused: false };
    expect(withPauseAsOf(running, '2026-01-05')).toBe(running);
  });

  it('reports a series as running from its resume day on', () => {
    expect(withPauseAsOf(cfg, '2026-01-06')).toEqual({ ...cfg, isPaused: false });
    expect(cfg.isPaused).toBe(true);
  });
});

import { performHapticFeedback, performHapticFeedbackWith } from './haptic-feedback';

describe('performHapticFeedback', () => {
  const win = window as { SUPAndroid?: unknown };
  let original: unknown;

  beforeEach(() => {
    original = win.SUPAndroid;
  });

  afterEach(() => {
    win.SUPAndroid = original;
  });

  it('forwards the type to the native bridge', () => {
    const spy = jasmine.createSpy('performHapticFeedback');
    win.SUPAndroid = { performHapticFeedback: spy };

    performHapticFeedback('confirm');

    expect(spy).toHaveBeenCalledWith('confirm');
  });

  it('is a no-op outside the Android app', () => {
    win.SUPAndroid = undefined;

    expect(() => performHapticFeedback('threshold')).not.toThrow();
  });

  it('is a no-op on an older APK without the method', () => {
    win.SUPAndroid = {};

    expect(() => performHapticFeedback('longPress')).not.toThrow();
  });

  it('swallows bridge errors', () => {
    win.SUPAndroid = {
      performHapticFeedback: () => {
        throw new Error('bridge gone');
      },
    };

    expect(() => performHapticFeedback('confirm')).not.toThrow();
  });
});

describe('performHapticFeedbackWith (iOS plugin)', () => {
  const win = window as { SUPAndroid?: unknown };
  let original: unknown;

  beforeEach(() => {
    original = win.SUPAndroid;
  });

  afterEach(() => {
    win.SUPAndroid = original;
  });

  it('forwards the type to the iOS plugin instead of the Android bridge', () => {
    const androidSpy = jasmine.createSpy('performHapticFeedback');
    win.SUPAndroid = { performHapticFeedback: androidSpy };
    const perform = jasmine.createSpy('perform').and.resolveTo();

    performHapticFeedbackWith('threshold', { perform });

    expect(perform).toHaveBeenCalledWith({ type: 'threshold' });
    expect(androidSpy).not.toHaveBeenCalled();
  });

  it('swallows a rejected plugin call', async () => {
    const rejection = Promise.reject(new Error('UNIMPLEMENTED'));
    const perform = jasmine.createSpy('perform').and.returnValue(rejection);

    expect(() => performHapticFeedbackWith('confirm', { perform })).not.toThrow();
    // Let the rejection settle; an unhandled one would fail the run.
    await rejection.catch(() => undefined);
  });

  it('swallows a synchronously throwing plugin', () => {
    const perform = jasmine.createSpy('perform').and.throwError('bridge gone');

    expect(() => performHapticFeedbackWith('longPress', { perform })).not.toThrow();
  });

  it('falls back to the Android bridge without an iOS plugin', () => {
    const androidSpy = jasmine.createSpy('performHapticFeedback');
    win.SUPAndroid = { performHapticFeedback: androidSpy };

    performHapticFeedbackWith('confirm', null);

    expect(androidSpy).toHaveBeenCalledWith('confirm');
  });
});

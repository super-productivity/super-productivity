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

  it('attaches a rejection handler that swallows a failed plugin call', () => {
    // A recording promise-like: the test harness does not surface unhandled
    // rejections, so assert the handler itself instead.
    let onRejected: ((reason: unknown) => unknown) | undefined;
    const result = {
      then: (_: unknown, rejected?: (reason: unknown) => unknown) => {
        onRejected = rejected;
        return result;
      },
      catch: (rejected: (reason: unknown) => unknown) => {
        onRejected = rejected;
        return result;
      },
    } as unknown as Promise<void>;
    const perform = jasmine.createSpy('perform').and.returnValue(result);

    performHapticFeedbackWith('confirm', { perform });

    expect(onRejected).toEqual(jasmine.any(Function));
    expect(() => onRejected?.(new Error('UNIMPLEMENTED'))).not.toThrow();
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

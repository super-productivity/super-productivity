import { isImeKeyEvent } from './is-ime-key-event';

describe('isImeKeyEvent()', () => {
  it('should be true while composing', () => {
    expect(isImeKeyEvent(new KeyboardEvent('keydown', { isComposing: true }))).toBeTrue();
  });

  it('should be true for the key Safari sends after the composition has ended', () => {
    expect(isImeKeyEvent({ isComposing: false, keyCode: 229 })).toBeTrue();
  });

  it('should be false for a normal Enter', () => {
    expect(isImeKeyEvent({ isComposing: false, keyCode: 13 })).toBeFalse();
    expect(isImeKeyEvent(new KeyboardEvent('keydown', { key: 'Enter' }))).toBeFalse();
  });
});

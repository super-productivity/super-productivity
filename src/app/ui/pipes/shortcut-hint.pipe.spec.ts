import { ShortcutHintPipe } from './shortcut-hint.pipe';

describe('ShortcutHintPipe', () => {
  const pipe = new ShortcutHintPipe();

  it('shows arrow keys as arrow glyphs', () => {
    expect(pipe.transform('Ctrl+Alt+ArrowUp')).toBe('Ctrl+Alt+↑');
    expect(pipe.transform('Ctrl+Alt+ArrowDown')).toBe('Ctrl+Alt+↓');
    expect(pipe.transform('Shift+ArrowLeft')).toBe('Shift+←');
    expect(pipe.transform('ArrowRight')).toBe('→');
  });

  it('leaves other keys unchanged', () => {
    expect(pipe.transform('Ctrl+D')).toBe('Ctrl+D');
    expect(pipe.transform('Backspace')).toBe('Backspace');
  });

  it('returns an empty string for an unset shortcut', () => {
    expect(pipe.transform(null)).toBe('');
    expect(pipe.transform(undefined)).toBe('');
  });
});

import { ShortcutGlyphsPipe } from './shortcut-glyphs.pipe';

describe('ShortcutGlyphsPipe', () => {
  const pipe = new ShortcutGlyphsPipe();

  it('shows the arrow keys as arrows', () => {
    expect(pipe.transform('Ctrl+Alt+ArrowUp')).toBe('Ctrl+Alt+↑');
    expect(pipe.transform('Ctrl+Alt+ArrowDown')).toBe('Ctrl+Alt+↓');
    expect(pipe.transform('Shift+ArrowLeft')).toBe('Shift+←');
    expect(pipe.transform('ArrowRight')).toBe('→');
  });

  it('leaves other keys as they are', () => {
    expect(pipe.transform('Ctrl+Shift+A')).toBe('Ctrl+Shift+A');
    expect(pipe.transform('Arrow')).toBe('Arrow');
  });

  it('shows nothing for an unset shortcut', () => {
    expect(pipe.transform(undefined)).toBe('');
    expect(pipe.transform(null)).toBe('');
  });
});

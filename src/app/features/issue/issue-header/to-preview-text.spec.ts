import { toPreviewText } from './to-preview-text';

describe('toPreviewText', () => {
  it('drops issue-template comments and heading markers', () => {
    expect(
      toPreviewText(
        '<!-- Please describe the bug -->\n## Describe the bug\nSync stalls after sleep.',
      ),
    ).toBe('Describe the bug Sync stalls after sleep.');
  });

  it('keeps link and image text but not their URLs', () => {
    expect(
      toPreviewText('See [the log](https://x.test/log) and ![screenshot](a.png).'),
    ).toBe('See the log and screenshot.');
  });

  it('removes list, quote, checkbox and emphasis markers', () => {
    expect(toPreviewText('> quoted\n- [ ] **open** item\n1. `step_one`')).toBe(
      'quoted open item step_one',
    );
  });

  it('removes HTML tags and Jira heading markers', () => {
    expect(toPreviewText('h2. Steps\n<p>Open <b>settings</b></p>')).toBe(
      'Steps Open settings',
    );
  });

  it('leaves plain text with underscores and asterisks in words alone', () => {
    expect(toPreviewText('retry_interval is 5*60 seconds')).toBe(
      'retry_interval is 5*60 seconds',
    );
  });

  it('keeps code-like text that only looks like markup', () => {
    expect(toPreviewText('__init__ returns Map<String, Integer>')).toBe(
      '__init__ returns Map<String, Integer>',
    );
    expect(toPreviewText('2024. We shipped it')).toBe('2024. We shipped it');
  });
});

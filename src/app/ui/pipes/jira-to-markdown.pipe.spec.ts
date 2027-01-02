import { JiraToMarkdownPipe } from './jira-to-markdown.pipe';

describe('JiraToMarkdownPipe', () => {
  const pipe = new JiraToMarkdownPipe();

  const timeMs = (input: string): number => {
    const start = performance.now();
    pipe.transform(input);
    return performance.now() - start;
  };

  describe('code blocks', () => {
    it('keeps the language', () => {
      expect(pipe.transform('{code:java}\nfoo()\n{code}')).toBe('```java\nfoo()\n```');
    });

    it('drops block parameters', () => {
      expect(pipe.transform('{code:title=Foo.java|borderStyle=solid}\nbar\n{code}')).toBe(
        '```\nbar\n```',
      );
    });

    it('keeps the language when parameters follow it', () => {
      expect(pipe.transform('{code:java|title=Foo.java}\nbar\n{code}')).toBe(
        '```java\nbar\n```',
      );
    });

    it('drops parameters beyond title/border/color ones', () => {
      expect(pipe.transform('{code:java|linenumbers=true}\nbar\n{code}')).toBe(
        '```java\nbar\n```',
      );
    });

    it('converts a block without language', () => {
      expect(pipe.transform('{code}\nx\n{code}')).toBe('```\nx\n```');
    });

    it('leaves the content of a code block unchanged', () => {
      const code = [
        '# install',
        'export MY_ENV_VAR=a[0]',
        '  * x = 2 * y * z; i++; j++',
        '|| ~a ^ b ^ c || !d && !e',
        'h1. {{ user_first_name }} -x- {color:red}',
      ].join('\n');

      expect(pipe.transform(`{code:java}\n${code}\n{code}`)).toBe(
        `\`\`\`java\n${code}\n\`\`\``,
      );
      expect(pipe.transform(`{noformat}\n${code}\n{noformat}`)).toBe(
        `\`\`\`\n${code}\n\`\`\``,
      );
    });

    it('leaves monospaced text unchanged', () => {
      expect(pipe.transform('run {{*.spec.ts [a] _b_ +c+}}')).toBe(
        'run `*.spec.ts [a] _b_ +c+`',
      );
    });

    it('converts the text around several code parts', () => {
      expect(
        pipe.transform('*a* {{b_c_d}} _e_\n{code}\n*f*\n{code}\n*{{g}}* ||{{h}}||'),
      ).toBe('**a** `b_c_d` *e*\n```\n*f*\n```\n**`g`** ||`h`||');
    });

    it('keeps a pipe in monospaced text inside its table cell', () => {
      expect(pipe.transform('||{{-x|-y}}||b||\n|{{c|d}}|e|\n{{f|g}}')).toBe(
        '\n|`-x\\|-y`|b|\n| --- | --- |\n|`c\\|d`|e|\n`f|g`',
      );
    });

    it('does not apply single-line rules across multi-line code', () => {
      expect(pipe.transform('Oops! {code}\na\n{code} Bang!')).toBe(
        'Oops! ```\na\n``` Bang!',
      );
    });

    it('shows {code} inside a preformatted block as text', () => {
      expect(pipe.transform('{noformat}\n{code}*a*{code}\n{noformat}')).toBe(
        '```\n{code}*a*{code}\n```',
      );
    });

    it('does not confuse the text with its own placeholders', () => {
      expect(pipe.transform('\uE0000\uE000 \uE0007\uE000 {{a}}')).toBe('0 7 `a`');
    });
  });

  describe('italic and inserted text', () => {
    it('converts several spans per line', () => {
      expect(pipe.transform('_d e_ (_f_), +g h+ +i+')).toBe(
        '*d e* (*f*), <ins>g h</ins> <ins>i</ins>',
      );
    });

    it('converts nested spans and spans with a marker inside a word', () => {
      expect(pipe.transform('*_a_* _b_c_ +1+2+')).toBe('***a*** *b_c* <ins>1+2</ins>');
    });

    ['snake_case_name', 'C++ and g++', '1+2+3', 'größe_änderung_ß'].forEach((text) => {
      it(`keeps "${text}"`, () => {
        expect(pipe.transform(text)).toBe(text);
      });
    });

    it('keeps markers inside a URL', () => {
      expect(pipe.transform('[docs|https://example.com/a_b_c+d+e]')).toBe(
        '[docs](https://example.com/a_b_c+d+e)',
      );
    });

    it('does not span lines or start before a space', () => {
      const text = 'a + b + c\n_d\ne_';
      expect(pipe.transform(text)).toBe(text);
    });
  });

  describe('table headers', () => {
    it('converts a header row and adds a separator row', () => {
      expect(pipe.transform('||a||b||')).toBe('\n|a|b|\n| --- | --- |');
    });

    it('ignores leading whitespace', () => {
      expect(pipe.transform('  ||a||')).toBe('\n|a|\n| --- |');
    });
  });

  describe('strikethrough and named links', () => {
    it('converts strikethrough', () => {
      expect(pipe.transform('a -bc- c')).toBe('a ~~bc~~ c');
    });

    it('converts a named link', () => {
      expect(pipe.transform('[text|http://x]')).toBe('[text](http://x)');
    });

    it('keeps a bracket before a named link', () => {
      expect(pipe.transform('[a[b|c]')).toBe('[a[b](c)');
    });
  });

  // Jira text is written by any user of the Jira instance; a crafted or
  // malformed description must not freeze the app (CodeQL js/redos #82, #83).
  describe('malformed input', () => {
    it('handles an unclosed code block with many parameters quickly', () => {
      expect(timeMs('{codetitle=' + 'atitle='.repeat(28))).toBeLessThan(200);
    });

    it('handles a long run of table bars quickly', () => {
      expect(timeMs('||'.repeat(22) + 'x')).toBeLessThan(200);
    });

    it('handles long whitespace before an unclosed strikethrough quickly', () => {
      expect(timeMs(' '.repeat(2000) + '-' + 'a'.repeat(2000))).toBeLessThan(200);
    });

    it('handles many unclosed italic and inserted spans quickly', () => {
      expect(timeMs('_b +c '.repeat(5000))).toBeLessThan(200);
      expect(timeMs('_' + 'a_'.repeat(16000))).toBeLessThan(200);
    });

    it('handles many unclosed named links quickly', () => {
      expect(timeMs('[a|'.repeat(1333))).toBeLessThan(200);
    });
  });
});

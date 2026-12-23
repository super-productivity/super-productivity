import { TestBed } from '@angular/core/testing';
import { SafeHtml } from '@angular/platform-browser';
import { RenderLinksPipe } from './render-links.pipe';

/** Extract the raw HTML string from a SafeHtml returned by the pipe. */
const html = (result: SafeHtml | string): string => {
  if (typeof result === 'string') return result;
  return (result as any).changingThisBreaksApplicationSecurity as string;
};

describe('RenderLinksPipe', () => {
  let pipe: RenderLinksPipe;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [RenderLinksPipe] });
    pipe = TestBed.inject(RenderLinksPipe);
  });

  describe('XSS Protection', () => {
    it('should HTML-escape content in markdown link titles, preventing XSS', () => {
      const result = html(
        pipe.transform('Task [<img src=x onerror=alert(1)>](https://example.com)'),
      );
      expect(result).not.toContain('<img');
      expect(result).toContain('&lt;img');
    });

    it('should HTML-escape raw HTML tags surrounding a URL', () => {
      const result = html(
        pipe.transform('<img src=x onerror=alert(1)> see https://example.com'),
      );
      expect(result).not.toContain('<img src=x');
      expect(result).toContain('&lt;img src=x');
      expect(result).toContain('href="https://example.com"');
    });

    it('should HTML-escape script tags in plain URL display text', () => {
      const result = html(
        pipe.transform('Task https://evil.com/<script>alert(1)</script>'),
      );
      expect(result).not.toContain('<script>');
      expect(result).toContain('&lt;script&gt;');
      expect(result).toContain('https://evil.com/');
    });

    it('should escape quote characters in href attributes to prevent attribute breakout', () => {
      const result = html(
        pipe.transform('Task [link](https://evil.com/"onmouseover="alert(1))'),
      );
      expect(result).toContain('&quot;onmouseover=&quot;');
      // The balanced (1) is included in the captured URL (regex supports one level
      // of balanced parens), so the href ends with alert(1) — still safely escaped.
      expect(result).toContain(
        'href="https://evil.com/&quot;onmouseover=&quot;alert(1)"',
      );
    });

    it('should escape ampersands in URLs', () => {
      const result = html(pipe.transform('Task https://example.com?a=1&b=2'));
      expect(result).toContain('&amp;');
    });

    it('should escape single quotes to prevent attribute injection', () => {
      const result = html(pipe.transform("Task with 'quotes' and https://example.com"));
      expect(result).not.toContain("'quotes'");
      expect(result).toContain('&#39;quotes&#39;');
    });

    it('should return plain text (no anchor tags) when no URLs are present', () => {
      const result = html(pipe.transform('Just plain text task'));
      expect(result).not.toContain('<a ');
    });

    it('should explicitly reject javascript: URLs in markdown links', () => {
      const result = html(pipe.transform('[Click](javascript:alert(1))'));
      expect(result).not.toContain('javascript:');
      expect(result).not.toContain('<a ');
    });

    it('should explicitly reject data: URLs', () => {
      const result = html(
        pipe.transform('[Click](data:text/html,<script>alert(1)</script>)'),
      );
      expect(result).not.toContain('data:');
      expect(result).not.toContain('<a ');
    });

    it('should explicitly reject vbscript: URLs', () => {
      const result = html(pipe.transform('[Click](vbscript:msgbox(1))'));
      expect(result).not.toContain('vbscript:');
      expect(result).not.toContain('<a ');
    });

    it('should allow safe protocols (http, https, file)', () => {
      const result = html(
        pipe.transform(
          '[HTTP](http://example.com) [HTTPS](https://example.com) [FILE](file:///path)',
        ),
      );
      expect(result).toContain('http://example.com');
      expect(result).toContain('https://example.com');
      expect(result).toContain('file:///path');
      expect((result.match(/<a /g) || []).length).toBe(3);
    });
  });

  describe('Mixed Content', () => {
    it('should render both markdown links and plain URLs in the same title', () => {
      const result = html(
        pipe.transform('Review [docs](https://docs.com) and https://example.com'),
      );
      expect(result).toContain('href="https://docs.com"');
      expect(result).toContain('>docs</a>');
      expect(result).toContain('href="https://example.com"');
      expect(result).toContain('>https://example.com</a>');
      expect((result.match(/<a /g) || []).length).toBe(2);
    });

    it('should not double-process URLs that are already in markdown links', () => {
      const result = html(pipe.transform('[https://example.com](https://example.com)'));
      expect((result.match(/<a /g) || []).length).toBe(1);
      expect(result).toContain('href="https://example.com"');
      expect(result).toContain('>https://example.com</a>');
    });

    it('should handle multiple markdown links and multiple plain URLs', () => {
      const result = html(
        pipe.transform(
          'Check [docs](https://docs.com) and [api](https://api.com), also see https://example.com and https://github.com',
        ),
      );
      expect((result.match(/<a /g) || []).length).toBe(4);
      expect(result).toContain('href="https://docs.com"');
      expect(result).toContain('href="https://api.com"');
      expect(result).toContain('href="https://example.com"');
      expect(result).toContain('href="https://github.com"');
    });
  });

  describe('aria-label on plain-URL links', () => {
    it('should add aria-label with the hostname for auto-detected URLs', () => {
      const result = html(pipe.transform('See https://github.com/some/path here'));
      expect(result).toContain('aria-label="Open link: github.com"');
    });

    it('should not add aria-label to markdown links (title already provides context)', () => {
      const result = html(pipe.transform('[GitHub](https://github.com/some/path)'));
      expect(result).not.toContain('aria-label=');
    });

    it('should omit aria-label when hostname cannot be determined', () => {
      // www. URLs are normalised to http:// so hostname is available
      const result = html(pipe.transform('See www.example.com here'));
      expect(result).toContain('aria-label="Open link: www.example.com"');
    });
  });

  describe('URL parsing: parentheses in markdown links', () => {
    it('should capture a Wikipedia-style URL with balanced parens', () => {
      const result = html(
        pipe.transform(
          '[C language](https://en.wikipedia.org/wiki/C_(programming_language))',
        ),
      );
      expect(result).toContain(
        'href="https://en.wikipedia.org/wiki/C_(programming_language)"',
      );
      expect((result.match(/<a /g) || []).length).toBe(1);
    });

    it('should not truncate plain URLs with balanced parens', () => {
      const result = html(
        pipe.transform('See https://en.wikipedia.org/wiki/C_(programming_language) here'),
      );
      expect(result).toContain(
        'href="https://en.wikipedia.org/wiki/C_(programming_language)"',
      );
    });
  });

  describe('URL parsing: trailing ) stripping', () => {
    it('should strip a trailing ) when the URL is written in parentheses', () => {
      const result = html(pipe.transform('Visit (https://example.com) for info'));
      expect(result).toContain('href="https://example.com"');
      expect(result).not.toContain('href="https://example.com)"');
      // The closing ) of the sentence should appear as text
      expect(result).toContain(') for info');
    });
  });

  describe('URL scheme allowlist', () => {
    it('should render ftp:// markdown link as plain title text, not a link', () => {
      // ftp:// is intentionally excluded from the safe-scheme allowlist.
      // The title text should appear but without an anchor.
      const result = html(pipe.transform('[My FTP server](ftp://files.example.com)'));
      expect(result).toContain('My FTP server');
      expect(result).not.toContain('<a ');
      expect(result).not.toContain('href=');
    });

    it('should render ssh:// markdown link as plain title text, not a link', () => {
      const result = html(pipe.transform('[SSH](ssh://server.example.com)'));
      expect(result).toContain('SSH');
      expect(result).not.toContain('<a ');
    });

    it('should render tel: URLs in markdown links (shared allowlist)', () => {
      const result = html(pipe.transform('[Call us](tel:+1234567890)'));
      expect(result).toContain('href="tel:+1234567890"');
      expect(result).toContain('>Call us</a>');
    });

    it('should render mailto: URLs in markdown links (shared allowlist)', () => {
      const result = html(pipe.transform('[Email](mailto:user@example.com)'));
      expect(result).toContain('href="mailto:user@example.com"');
      expect(result).toContain('>Email</a>');
    });

    it('should render mid: URLs in markdown links (shared allowlist)', () => {
      const result = html(
        pipe.transform(
          '[Email-Message](mid:C64456A5-3E51-42D7-AB0B-B47B7DAFFEF3@example.com)',
        ),
      );
      expect(result).toContain('Email-Message');
      expect(result).toContain('<a ');
    });

    // #8429: app deep-links must behave the same here as in markdown notes.
    it('should render app deep-link schemes (obsidian:, vscode:) verbatim as links', () => {
      const result = html(
        pipe.transform(
          '[Note](obsidian://open?vault=Notes) and [Code](vscode://file/home/x.ts)',
        ),
      );
      expect(result).toContain('href="obsidian://open?vault=Notes"');
      expect(result).toContain('href="vscode://file/home/x.ts"');
      // schemes are preserved verbatim — never prefixed with http://
      expect(result).not.toContain('http://obsidian');
      expect(result).not.toContain('http://vscode');
      expect((result.match(/<a /g) || []).length).toBe(2);
    });

    it('should link a markdown task link but no other superproductivity:// action (#12606)', () => {
      const uri = 'superproductivity://open-task?id=Xh7mR2kq9VbN4tYc1LpZs';
      expect(html(pipe.transform(`[Task](${uri})`))).toContain(`href="${uri}"`);
      expect(
        html(pipe.transform('[Task](superproductivity://create-task?title=x)')),
      ).not.toContain('<a ');
    });

    it('should render a markdown snapnote: link in a title (#12606)', () => {
      const uri = 'snapnote://note?uuid=94e74b4d-0275-470a-8ef5-cd375c18a3cd';
      expect(html(pipe.transform(`[file](${uri})`))).toContain(`href="${uri}"`);
    });

    it('should auto-link plain webexteams:// URIs and preserve query params', () => {
      const uri =
        'webexteams://im?space=ff135070-68f8-11f1-9229-c7e6cca7a7cd&message=f4f13440-6b50-11f1-8868-03e71232fa87';
      const result = html(pipe.transform(`Open ${uri}`));

      expect(result).toContain(`href="${uri.replace(/&/g, '&amp;')}"`);
      expect(result).toContain(
        '>webexteams://im?space=ff135070-68f8-11f1-9229-c7e6cca7a7cd&amp;message=f4f13440-6b50-11f1-8868-03e71232fa87</a>',
      );
      expect(result).not.toContain('http://webexteams');
    });

    it('should reject empty URLs in markdown links', () => {
      const result = html(pipe.transform('[text]()'));
      expect(result).toContain('text');
      expect(result).not.toContain('<a ');
      expect(result).not.toContain('href=');
    });
  });

  describe('URL parsing: trailing punctuation stripping', () => {
    it('should strip a trailing comma from an auto-detected URL', () => {
      const result = html(pipe.transform('See https://example.com, for details'));
      expect(result).toContain('href="https://example.com"');
      expect(result).not.toContain('href="https://example.com,"');
      expect(result).toContain(', for details');
    });

    it('should strip a trailing period from an auto-detected URL', () => {
      const result = html(pipe.transform('Go to https://example.com.'));
      expect(result).toContain('href="https://example.com"');
      expect(result).not.toContain('href="https://example.com."');
    });
  });

  describe('ReDoS protection', () => {
    it('should handle extremely long URLs without performance degradation', () => {
      const prefix = 'https://example.com/';
      const longUrl = `${prefix}${'a'.repeat(1990 - prefix.length)}`;

      const startTime = performance.now();
      const result = html(pipe.transform(`Check ${longUrl} for details`));

      expect(performance.now() - startTime).toBeLessThan(100);
      expect(result).toContain('href=');
    });

    it('should handle URLs at exactly 2000 characters', () => {
      const prefix = 'https://example.com/';
      const longUrl = `${prefix}${'a'.repeat(2000 - prefix.length)}`;
      const result = html(pipe.transform(longUrl));
      expect(result).toContain('href=');
      expect(result).toContain(longUrl);
    });
  });
});

import {
  escapeHtmlAttr,
  markedOptionsFactory,
  parseImageDimensionsFromTitle,
  preprocessMarkdown,
} from './marked-options-factory';
import { marked } from 'marked';

/**
 * Parse markdown using our factory config, same as the app does at runtime.
 * Resets marked defaults first to avoid cross-test pollution.
 */
const parseWithFactory = (markdown: string): string => {
  marked.setOptions(marked.getDefaults());
  const options = markedOptionsFactory();
  marked.setOptions(options);
  return marked.parse(markdown) as string;
};

describe('markedOptionsFactory', () => {
  let options: ReturnType<typeof markedOptionsFactory>;

  beforeEach(() => {
    options = markedOptionsFactory();
  });

  it('should return a MarkedOptions object', () => {
    expect(options).toBeDefined();
    expect(options.renderer).toBeDefined();
    expect(options.gfm).toBe(true);
    expect(options.breaks).toBe(true);
  });

  describe('checkbox renderer', () => {
    it('should return empty string for unchecked items', () => {
      const result = (options.renderer as any).checkbox({ checked: false });
      expect(result).toBe('');
    });

    it('should return empty string for checked items', () => {
      const result = (options.renderer as any).checkbox({ checked: true });
      expect(result).toBe('');
    });
  });

  // Integration tests: parse real markdown through the full marked pipeline (#6379)
  describe('full pipeline checklist rendering (issue #6379)', () => {
    it('should not produce native <input> checkbox for unchecked items', () => {
      const html = parseWithFactory('- [ ] Item 1');
      expect(html).not.toContain('<input');
      expect(html).toContain('checkbox-wrapper');
      expect(html).toContain('check_box_outline_blank');
    });

    it('should not produce native <input> checkbox for checked items', () => {
      const html = parseWithFactory('- [x] Item 1');
      expect(html).not.toContain('<input');
      expect(html).toContain('checkbox-wrapper');
      expect(html).toContain('check_box');
    });

    it('should not produce native <input> checkbox for multiple items', () => {
      const html = parseWithFactory('- [ ] Item 1\n- [x] Item 2\n- [ ] Item 3');
      expect(html).not.toContain('<input');
      expect(html).toContain('check_box_outline_blank');
      expect(html).toContain('check_box');
    });

    it('should not produce native <input> checkbox for gapped list items', () => {
      const html = parseWithFactory('- [ ] Item 1\n\n- [ ] Item 2\n');
      expect(html).not.toContain('<input');
      expect(html).toContain('checkbox-wrapper');
    });

    it('should render exactly one checkbox span per item', () => {
      const html = parseWithFactory('- [ ] A\n- [x] B');
      const uncheckedCount = (html.match(/check_box_outline_blank/g) || []).length;
      const checkedCount = (html.match(/>check_box</g) || []).length;
      expect(uncheckedCount).toBe(1);
      expect(checkedCount).toBe(1);
    });
  });

  describe('listitem renderer', () => {
    it('should render regular list item without checkbox', () => {
      const result = options.renderer!.listitem({
        text: 'Regular item',
        task: false,
        checked: undefined,
      } as any);
      expect(result).toBe('<li>Regular item</li>');
      expect(result).not.toContain('checkbox-wrapper');
    });

    it('should render unchecked task list item with checkbox', () => {
      const result = options.renderer!.listitem({
        text: 'Task item',
        task: true,
        checked: false,
      } as any);
      expect(result).toContain('checkbox-wrapper');
      expect(result).toContain('undone');
      expect(result).toContain('check_box_outline_blank');
      expect(result).toContain('Task item');
      expect(result).toContain('<span class="checkbox-label">Task item</span>');
    });

    it('should render checked task list item with checkbox', () => {
      const result = options.renderer!.listitem({
        text: 'Completed task',
        task: true,
        checked: true,
      } as any);
      expect(result).toContain('checkbox-wrapper');
      expect(result).toContain('done');
      expect(result).not.toContain('undone');
      expect(result).toContain('check_box');
      expect(result).not.toContain('check_box_outline_blank');
      expect(result).toContain('Completed task');
      expect(result).toContain('<span class="checkbox-label">Completed task</span>');
    });

    it('should handle undefined checked value as unchecked', () => {
      const result = options.renderer!.listitem({
        text: 'Task with undefined checked',
        task: true,
        checked: undefined,
      } as any);
      expect(result).toContain('checkbox-wrapper');
      expect(result).toContain('undone');
      expect(result).toContain('check_box_outline_blank');
    });

    it('should have space between checkbox and text for proper visual separation', () => {
      const result = options.renderer!.listitem({
        text: 'Spaced item',
        task: true,
        checked: false,
      } as any);
      expect(result).toMatch(
        /<\/span> <span class="checkbox-label">Spaced item<\/span><\/li>/,
      );
    });

    // Tests for gapped and nested lists (issue #6244)
    // In marked v17, loose lists (with blank lines) have block-level tokens like paragraph
    describe('gapped and nested lists (issue #6244)', () => {
      // Mock parser that handles both parse() and parseInline()
      const createMockParser = (): {
        parse: (tokens: any[]) => string;
        parseInline: (tokens: any[]) => string;
      } => ({
        parse: (tokens: any[]) =>
          tokens
            .map((t: any) => {
              // Handle paragraph tokens (block-level)
              if (t.type === 'paragraph' && t.tokens) {
                return `<p>${t.tokens.map((inner: any) => inner.raw || inner.text || '').join('')}</p>`;
              }
              // Handle list tokens (nested lists)
              if (t.type === 'list') {
                return '<ul><li>nested item</li></ul>';
              }
              return t.raw || t.text || '';
            })
            .join(''),
        parseInline: (tokens: any[]) =>
          tokens.map((t: any) => t.raw || t.text || '').join(''),
      });

      it('should render gapped checklist items without error and without p tags', () => {
        const mockParser = createMockParser();
        const listitemRenderer = options.renderer!.listitem.bind({ parser: mockParser });

        // Loose list items have paragraph tokens instead of raw text
        // For task items, the paragraph should be unwrapped to keep checkbox on same line
        const result = listitemRenderer({
          text: '',
          task: true,
          checked: false,
          tokens: [
            {
              type: 'paragraph',
              tokens: [{ type: 'text', raw: 'First item', text: 'First item' }],
            },
          ],
        } as any);

        expect(result).toContain('checkbox-wrapper');
        expect(result).toContain('First item');
        expect(result).not.toContain('undefined');
        // Task items should NOT have <p> tags to keep checkbox and text on same line
        expect(result).not.toContain('<p>');
      });

      it('should render gapped regular list items without error', () => {
        const mockParser = createMockParser();
        const listitemRenderer = options.renderer!.listitem.bind({ parser: mockParser });

        const result = listitemRenderer({
          text: '',
          task: false,
          checked: undefined,
          tokens: [
            {
              type: 'paragraph',
              tokens: [{ type: 'text', raw: 'Loose item', text: 'Loose item' }],
            },
          ],
        } as any);

        expect(result).toBe('<li><p>Loose item</p></li>');
      });

      it('should render nested list items without error', () => {
        const mockParser = createMockParser();
        const listitemRenderer = options.renderer!.listitem.bind({ parser: mockParser });

        const result = listitemRenderer({
          text: '',
          task: false,
          checked: undefined,
          tokens: [
            { type: 'text', raw: 'Parent item', text: 'Parent item' },
            { type: 'list', items: [{ text: 'nested item' }] },
          ],
        } as any);

        expect(result).toContain('Parent item');
        expect(result).toContain('<ul>');
        expect(result).toContain('nested item');
      });

      it('should render gapped checklist with inline formatting', () => {
        // Mock parse() that produces <p> wrapped content with inline formatting
        const mockParser = {
          parse: (tokens: any[]): string =>
            tokens
              .map((t: any) => {
                if (t.type === 'paragraph' && t.tokens) {
                  return `<p>${t.tokens
                    .map((inner: any) => {
                      if (inner.type === 'strong')
                        return `<strong>${inner.text}</strong>`;
                      return inner.raw || inner.text || '';
                    })
                    .join('')}</p>`;
                }
                return t.raw || t.text || '';
              })
              .join(''),
          parseInline: (tokens: any[]): string =>
            tokens.map((t: any) => t.raw || t.text || '').join(''),
        };
        const listitemRenderer = options.renderer!.listitem.bind({ parser: mockParser });

        const result = listitemRenderer({
          text: '',
          task: true,
          checked: true,
          tokens: [
            {
              type: 'paragraph',
              tokens: [
                { type: 'text', raw: 'Task with ', text: 'Task with ' },
                { type: 'strong', raw: '**bold**', text: 'bold' },
              ],
            },
          ],
        } as any);

        expect(result).toContain('checkbox-wrapper');
        expect(result).toContain('done');
        expect(result).toContain('<strong>bold</strong>');
        // Task items should NOT have <p> tags (stripped by post-processing)
        expect(result).not.toContain('<p>');
      });

      it('should still render tight lists correctly', () => {
        const mockParser = createMockParser();
        const listitemRenderer = options.renderer!.listitem.bind({ parser: mockParser });

        // Tight list items have inline tokens directly (no paragraph wrapper)
        const result = listitemRenderer({
          text: 'Tight item',
          task: false,
          checked: undefined,
          tokens: [{ type: 'text', raw: 'Tight item', text: 'Tight item' }],
        } as any);

        expect(result).toBe('<li>Tight item</li>');
      });
    });
  });

  describe('link renderer', () => {
    it('should render link with target="_blank"', () => {
      // In marked v17, the link renderer receives tokens that need to be parsed
      // We need to bind a mock parser context
      const mockParser = {
        parseInline: (tokens: any[]) =>
          tokens.map((t: any) => t.raw || t.text || '').join(''),
      };
      const linkRenderer = options.renderer!.link.bind({ parser: mockParser });

      const result = linkRenderer({
        href: 'http://example.com',
        title: 'Example',
        tokens: [{ type: 'text', raw: 'Click here', text: 'Click here' }],
      } as any);
      expect(result).toContain('target="_blank"');
      expect(result).toContain('href="http://example.com"');
      expect(result).toContain('title="Example"');
      expect(result).toContain('Click here');
    });

    it('should handle empty title', () => {
      const mockParser = {
        parseInline: (tokens: any[]) =>
          tokens.map((t: any) => t.raw || t.text || '').join(''),
      };
      const linkRenderer = options.renderer!.link.bind({ parser: mockParser });

      const result = linkRenderer({
        href: 'http://example.com',
        title: null,
        tokens: [{ type: 'text', raw: 'Link', text: 'Link' }],
      } as any);
      expect(result).toContain('title=""');
    });

    it('should add rel="noopener noreferrer"', () => {
      const mockParser = { parseInline: () => 'x' };
      const result = options.renderer!.link.bind({ parser: mockParser })({
        href: 'http://example.com',
        title: null,
        tokens: [],
      } as any);
      expect(result).toContain('rel="noopener noreferrer"');
    });

    // Defense-in-depth: parity with the image renderer (XSS, GHSA-4rrp-xhp8-hf4p).
    it('should escape a malicious href/title so they cannot inject an attribute', () => {
      const mockParser = { parseInline: () => 'x' };
      const result = options.renderer!.link.bind({ parser: mockParser })({
        href: 'http://x" onmouseover="alert(1)',
        title: '" onfocus="alert(2)',
        tokens: [],
      } as any);
      expect(result).not.toContain('onmouseover="');
      expect(result).not.toContain('onfocus="');
      expect(result).toContain('href="http://x&quot; onmouseover=&quot;alert(1)"');
      expect(result).toContain('title="&quot; onfocus=&quot;alert(2)"');
    });

    // GHSA-hr87-735w-hfq3: the rendered href is passed verbatim to
    // shell.openExternal on click, so unsafe schemes must never become anchors.
    describe('unsafe URL schemes (GHSA-hr87-735w-hfq3)', () => {
      const mockParser = {
        parseInline: (tokens: any[]) =>
          tokens.map((t: any) => t.raw || t.text || '').join(''),
      };

      [
        'ms-calculator:',
        'javascript:alert(1)',
        'ssh://h',
        '\\\\host\\share',
        'file:///%2e%2e/%2F%2Fhost/share',
      ].forEach((href) => {
        it(`renders "${href}" as inert text, not an anchor`, () => {
          const linkRenderer = options.renderer!.link.bind({ parser: mockParser });
          const result = linkRenderer({
            href,
            title: 'x',
            tokens: [{ type: 'text', raw: 'Click here', text: 'Click here' }],
          } as any);
          expect(result).not.toContain('<a ');
          expect(result).not.toContain(`href="${href}"`);
          expect(result).toContain('Click here');
        });
      });

      it('still renders allowed schemes (mailto:, file:, app deep-links) as anchors', () => {
        const linkRenderer = options.renderer!.link.bind({ parser: mockParser });
        [
          'mailto:a@b.com',
          'mid:message-id',
          'file:///tmp/x',
          'https://example.com',
          // #8429: app deep-links must stay clickable
          'obsidian://open?vault=Notes',
          'vscode://file/home/user/x.ts',
          'siyuan://blocks/20240101000000-abcdefg',
          'superproductivity://open-task?id=Xh7mR2kq9VbN4tYc1LpZs',
          'snapnote://note?uuid=94e74b4d-0275-470a-8ef5-cd375c18a3cd',
          'x-devonthink-item://23082026-1234-5678-9ABC-DEF012345678',
          'webexteams://im?space=ff135070-68f8-11f1-9229-c7e6cca7a7cd&message=f4f13440-6b50-11f1-8868-03e71232fa87',
        ].forEach((href) => {
          const result = linkRenderer({
            href,
            title: '',
            tokens: [{ type: 'text', raw: 'L', text: 'L' }],
          } as any);
          expect(result).toContain(`href="${escapeHtmlAttr(href)}"`);
        });
      });

      it('renders a schemeless bare-domain link as an http:// anchor', () => {
        const linkRenderer = options.renderer!.link.bind({ parser: mockParser });
        [
          ['www.example.com', 'http://www.example.com'],
          ['example.com/path?q=1', 'http://example.com/path?q=1'],
          // Protocol-relative — same handling as in task titles (renderLinks).
          ['//example.com', 'https://example.com'],
        ].forEach(([href, expected]) => {
          const result = linkRenderer({
            href,
            title: '',
            tokens: [{ type: 'text', raw: 'L', text: 'L' }],
          } as any);
          expect(result).toContain(`href="${expected}"`);
        });
      });

      it('leaves everything but a bare web host to the scheme gate (still blocked)', () => {
        const linkRenderer = options.renderer!.link.bind({ parser: mockParser });
        [
          '#section',
          './notes.md',
          '/abs/path',
          // Registrable TLDs: a note's relative file reference must not become a
          // one-click visit to a stranger's domain.
          'readme.md',
          'report.zip',
          'example.com',
          // Scheme-shaped hrefs must reach the gate unrewritten, so a future
          // dot-containing allowlisted scheme cannot be hijacked by the prefix.
          'com.evil.app://x',
          'ms.msdt:1234',
          // `host:port@other` is userinfo, not a port — never a bare host.
          'trusted-bank.com:8080@evil.com/login',
        ].forEach((href) => {
          const result = linkRenderer({
            href,
            title: '',
            tokens: [{ type: 'text', raw: 'Click here', text: 'Click here' }],
          } as any);
          expect(result).withContext(href).not.toContain('<a ');
          expect(result).withContext(href).toContain('Click here');
        });
      });

      it('escapes a quote-injection href so it cannot break out of the attribute', () => {
        const linkRenderer = options.renderer!.link.bind({ parser: mockParser });
        const result = linkRenderer({
          href: 'https://example.com/" onmouseover="alert(1)',
          title: 'a"b',
          tokens: [{ type: 'text', raw: 'L', text: 'L' }],
        } as any);
        expect(result).not.toContain('onmouseover="alert(1)"');
        expect(result).toContain('&quot;');
        expect(result).toContain(
          'href="https://example.com/&quot; onmouseover=&quot;alert(1)"',
        );
      });
    });

    it('auto-links raw webexteams:// URIs with their query string intact', () => {
      const uri =
        'webexteams://im?space=ff135070-68f8-11f1-9229-c7e6cca7a7cd&message=f4f13440-6b50-11f1-8868-03e71232fa87';
      const result = parseWithFactory(`Open ${uri}`);

      expect(result).toContain(`href="${uri.replace(/&/g, '&amp;')}"`);
      expect(result).toContain(
        'webexteams://im?space=ff135070-68f8-11f1-9229-c7e6cca7a7cd&amp;message=f4f13440-6b50-11f1-8868-03e71232fa87',
      );
    });
  });

  describe('image renderer', () => {
    it('should render basic image with alt text', () => {
      const result = options.renderer!.image({
        href: 'http://example.com/image.png',
        title: null,
        text: 'Alt text',
      } as any);
      expect(result).toContain('src="http://example.com/image.png"');
      expect(result).toContain('alt="Alt text"');
      expect(result).toContain('loading="lazy"');
    });

    it('should render image with width and height from title', () => {
      const result = options.renderer!.image({
        href: 'http://example.com/image.png',
        title: '200|150',
        text: 'Sized image',
      } as any);
      expect(result).toContain('width="200"');
      expect(result).toContain('height="150"');
      expect(result).not.toContain('title=');
    });

    it('should render image with width only', () => {
      const result = options.renderer!.image({
        href: 'http://example.com/image.png',
        title: '300|',
        text: 'Width only',
      } as any);
      expect(result).toContain('width="300"');
      expect(result).not.toContain('height=');
    });

    it('should render image with height only', () => {
      const result = options.renderer!.image({
        href: 'http://example.com/image.png',
        title: '|250',
        text: 'Height only',
      } as any);
      expect(result).toContain('height="250"');
      expect(result).not.toContain('width=');
    });

    it('should render regular title when not in dimension format', () => {
      const result = options.renderer!.image({
        href: 'http://example.com/image.png',
        title: 'A descriptive title',
        text: 'Image',
      } as any);
      expect(result).toContain('title="A descriptive title"');
      expect(result).not.toContain('width=');
      expect(result).not.toContain('height=');
    });

    it('should handle null title', () => {
      const result = options.renderer!.image({
        href: 'http://example.com/image.png',
        title: null,
        text: 'No title',
      } as any);
      expect(result).not.toContain('title=');
      expect(result).toContain('alt="No title"');
    });

    // Defense-in-depth: the raw renderer output must not be attribute-injectable
    // even before the Angular HTML sanitizer runs over it (XSS, GHSA-4rrp-xhp8-hf4p).
    describe('attribute escaping', () => {
      it('should escape a malicious alt that tries to break out of the attribute', () => {
        const result = options.renderer!.image({
          href: 'http://example.com/x.png',
          title: null,
          text: '" onerror="alert(1)',
        } as any);
        expect(result).not.toContain('onerror="');
        expect(result).toContain('alt="&quot; onerror=&quot;alert(1)"');
      });

      it('should escape a malicious href', () => {
        const result = options.renderer!.image({
          href: 'x" onerror="alert(1)',
          title: null,
          text: 'a',
        } as any);
        expect(result).not.toContain('onerror="');
        expect(result).toContain('src="x&quot; onerror=&quot;alert(1)"');
      });

      it('should escape a malicious (non-dimension) title', () => {
        const result = options.renderer!.image({
          href: 'http://example.com/x.png',
          title: '" onmouseover="alert(1)',
          text: 'a',
        } as any);
        expect(result).not.toContain('onmouseover="');
        expect(result).toContain('title="&quot; onmouseover=&quot;alert(1)"');
      });

      it('should escape & < > so they cannot start a new tag/entity', () => {
        const result = options.renderer!.image({
          href: 'http://example.com/x.png?a=1&b=2',
          title: null,
          text: '<b>x</b> & y',
        } as any);
        expect(result).toContain('src="http://example.com/x.png?a=1&amp;b=2"');
        expect(result).toContain('alt="&lt;b&gt;x&lt;/b&gt; &amp; y"');
      });

      it('should still render legitimate images unchanged', () => {
        const result = options.renderer!.image({
          href: 'blob:https://app/abc-123',
          title: null,
          text: 'pasted image',
        } as any);
        expect(result).toBe(
          '<img alt="pasted image" src="blob:https://app/abc-123" loading="lazy">',
        );
      });
    });

    // GHSA-hr87-735w-hfq3: an image src auto-loads on render (no click), so a
    // remote file:// / UNC src would silently leak the user's NTLM hash. Such
    // srcs must never reach the `src` attribute.
    describe('unsafe image src (GHSA-hr87-735w-hfq3)', () => {
      [
        'file://192.168.1.100/share/pixel.png',
        'file:////host/share/pixel.png',
        'file:///%5C%5Chost/share/pixel.png',
        'file:///%2F%2Fhost/share/pixel.png',
        'file:///%2e%2e/%2F%2Fhost/share/pixel.png',
        '\\\\host\\share\\pixel.png',
        '//host/share/pixel.png',
      ].forEach((href) => {
        it(`blocks remote/UNC src "${href}" (renders no <img>)`, () => {
          const result = options.renderer!.image({
            href,
            title: null,
            text: 'Alt text',
          } as any);
          expect(result).not.toContain('<img');
          expect(result).not.toContain(`src="${href}"`);
          expect(result).toContain('Alt text');
        });
      });

      it('still renders local file:// and remote web/data images', () => {
        [
          'file:///home/user/img.png',
          'http://example.com/img.png',
          'https://example.com/img.png',
          'data:image/png;base64,iVBORw0KGgo=',
          'blob:https://example.com/abc',
        ].forEach((href) => {
          const result = options.renderer!.image({
            href,
            title: null,
            text: 'L',
          } as any);
          expect(result).toContain(`src="${href}"`);
        });
      });

      it('escapes the blocked-image alt text so it cannot inject markup', () => {
        const result = options.renderer!.image({
          href: 'file://host/share/x.png',
          title: null,
          text: '<img src=x onerror=alert(1)>',
        } as any);
        expect(result).not.toContain('<img');
        expect(result).toContain('&lt;img src=x onerror=alert(1)&gt;');
      });
    });
  });

  describe('paragraph renderer', () => {
    it('should render soft line breaks in parsed markdown notes (issue #8054)', () => {
      const html = parseWithFactory('1\n2\n3');

      expect(html).toContain('1<br>2<br>3');
      expect(html).not.toContain('1 2 3');
    });

    it('should render simple paragraph', () => {
      const mockParser = {
        parseInline: (tokens: any[]) =>
          tokens.map((t: any) => t.raw || t.text || '').join(''),
      };
      const paragraphRenderer = options.renderer!.paragraph.bind({ parser: mockParser });

      const result = paragraphRenderer({
        tokens: [{ type: 'text', raw: 'Simple paragraph', text: 'Simple paragraph' }],
      } as any);
      expect(result).toBe('<p>Simple paragraph</p>');
    });

    it('should convert h1. syntax to heading', () => {
      const mockParser = {
        parseInline: (tokens: any[]) =>
          tokens.map((t: any) => t.raw || t.text || '').join(''),
      };
      const paragraphRenderer = options.renderer!.paragraph.bind({ parser: mockParser });

      const result = paragraphRenderer({
        tokens: [{ type: 'text', raw: 'h1. My Heading', text: 'h1. My Heading' }],
      } as any);
      expect(result).toBe('<h1> My Heading</h1>');
    });

    it('should convert h2. syntax to heading', () => {
      const mockParser = {
        parseInline: (tokens: any[]) =>
          tokens.map((t: any) => t.raw || t.text || '').join(''),
      };
      const paragraphRenderer = options.renderer!.paragraph.bind({ parser: mockParser });

      const result = paragraphRenderer({
        tokens: [{ type: 'text', raw: 'h2. Subheading', text: 'h2. Subheading' }],
      } as any);
      expect(result).toBe('<h2> Subheading</h2>');
    });

    it('should not corrupt URLs or image srcs containing h<digit>.', () => {
      expect(parseWithFactory('https://auth0.com/docs')).toBe(
        '<p><a target="_blank" rel="noopener noreferrer" href="https://auth0.com/docs" title="">https://auth0.com/docs</a></p>',
      );
      expect(parseWithFactory('![chart](https://example.com/graph1.png)')).toBe(
        '<p><img alt="chart" src="https://example.com/graph1.png" loading="lazy"></p>',
      );
      expect(parseWithFactory('[doc](https://example.com/path1.html)')).toBe(
        '<p><a target="_blank" rel="noopener noreferrer" href="https://example.com/path1.html" title="">doc</a></p>',
      );
    });

    it('should not convert inline hN., filenames, or h0. into headings', () => {
      expect(parseWithFactory('See h1. details')).toBe('<p>See h1. details</p>');
      expect(parseWithFactory('h1.png')).toBe('<p>h1.png</p>');
      expect(parseWithFactory('h0. Not a heading')).toBe('<p>h0. Not a heading</p>');
    });

    it('should keep heading separate from following lines with breaks: true', () => {
      expect(parseWithFactory('h1. Title\nBody')).toBe('<h1> Title</h1><p>Body</p>');
      expect(parseWithFactory('Intro\nh1. Title\nBody')).toBe(
        '<p>Intro</p><h1> Title</h1><p>Body</p>',
      );
    });

    it('should emit balanced HTML when parseInline contains a literal newline', () => {
      const mockParser = {
        parseInline: (tokens: any[]) =>
          tokens.map((t: any) => t.raw || t.text || '').join(''),
      };
      const paragraphRenderer = options.renderer!.paragraph.bind({ parser: mockParser });

      expect(
        paragraphRenderer({
          tokens: [{ type: 'text', raw: 'h1. Title\nBody', text: 'h1. Title\nBody' }],
        } as any),
      ).toBe('<h1> Title</h1><p>Body</p>');
    });
  });

  // Note: URL auto-linking is handled automatically by marked v17 with gfm: true.
  // We intentionally do NOT override renderer.text for this - the lexer converts
  // URLs to link tokens before they reach the text renderer.
});

describe('parseImageDimensionsFromTitle', () => {
  it('should parse width and height from title', () => {
    const result = parseImageDimensionsFromTitle('200|150');
    expect(result).toEqual({ width: '200', height: '150' });
  });

  it('should parse width only', () => {
    const result = parseImageDimensionsFromTitle('300|');
    expect(result).toEqual({ width: '300', height: undefined });
  });

  it('should parse height only', () => {
    const result = parseImageDimensionsFromTitle('|250');
    expect(result).toEqual({ width: undefined, height: '250' });
  });

  it('should return empty object for null title', () => {
    const result = parseImageDimensionsFromTitle(null);
    expect(result).toEqual({});
  });

  it('should return empty object for non-dimension format', () => {
    const result = parseImageDimensionsFromTitle('A regular title');
    expect(result).toEqual({});
  });

  it('should return empty object for empty string', () => {
    const result = parseImageDimensionsFromTitle('');
    expect(result).toEqual({});
  });

  it('should handle pipe only', () => {
    const result = parseImageDimensionsFromTitle('|');
    expect(result).toEqual({ width: undefined, height: undefined });
  });
});

describe('preprocessMarkdown', () => {
  it('should convert image sizing syntax to title format', () => {
    const input = '![alt text](http://example.com/image.png =200x150)';
    const result = preprocessMarkdown(input);
    expect(result).toBe('![alt text](http://example.com/image.png "200|150")');
  });

  it('should handle width only', () => {
    const input = '![alt](url.png =300x)';
    const result = preprocessMarkdown(input);
    expect(result).toBe('![alt](url.png "300|")');
  });

  it('should handle height only', () => {
    const input = '![alt](url.png =x250)';
    const result = preprocessMarkdown(input);
    expect(result).toBe('![alt](url.png "|250")');
  });

  it('should handle multiple images in text', () => {
    const input = 'Some text ![img1](a.png =100x100) more ![img2](b.png =200x200) end';
    const result = preprocessMarkdown(input);
    expect(result).toBe(
      'Some text ![img1](a.png "100|100") more ![img2](b.png "200|200") end',
    );
  });

  it('should not modify images without sizing syntax', () => {
    const input = '![alt](http://example.com/image.png)';
    const result = preprocessMarkdown(input);
    expect(result).toBe('![alt](http://example.com/image.png)');
  });

  it('should not modify images with regular title', () => {
    const input = '![alt](http://example.com/image.png "A title")';
    const result = preprocessMarkdown(input);
    expect(result).toBe('![alt](http://example.com/image.png "A title")');
  });

  it('should leave sizing syntax inside a fenced code block alone', () => {
    const input = '```md\n![alt](url.png =200x100)\n```';
    const result = preprocessMarkdown(input);
    expect(result).toBe(input);
  });

  it('should leave sizing syntax inside a tilde fence alone', () => {
    const input = '~~~\n![alt](url.png =200x100)\n~~~';
    const result = preprocessMarkdown(input);
    expect(result).toBe(input);
  });

  it('should resume rewriting after the fence closes', () => {
    const input = '![a](a.png =1x2)\n```\n![b](b.png =3x4)\n```\n![c](c.png =5x6)';
    const result = preprocessMarkdown(input);
    expect(result).toBe(
      '![a](a.png "1|2")\n```\n![b](b.png =3x4)\n```\n![c](c.png "5|6")',
    );
  });

  it('should recognise an indented fence and a longer closing fence', () => {
    const input = '   ````\n![alt](url.png =1x2)\n   `````\n![after](a.png =3x4)';
    const result = preprocessMarkdown(input);
    expect(result).toBe('   ````\n![alt](url.png =1x2)\n   `````\n![after](a.png "3|4")');
  });

  it('should not close a fence with a shorter run of backticks', () => {
    const input = '````\n![alt](url.png =1x2)\n```\n![still inside](b.png =3x4)';
    const result = preprocessMarkdown(input);
    expect(result).toBe(input);
  });

  it('should leave an unclosed fence as code to the end of the note', () => {
    const input = 'before ![a](a.png =1x2)\n```\n![b](b.png =3x4)';
    const result = preprocessMarkdown(input);
    expect(result).toBe('before ![a](a.png "1|2")\n```\n![b](b.png =3x4)');
  });

  it('should not open a fence on a line of inline code', () => {
    // a backtick in the info string makes it a code span, not a fence
    const input = '```npm install``` then run it\n![a](a.png =10x20)';
    const result = preprocessMarkdown(input);
    expect(result).toBe('```npm install``` then run it\n![a](a.png "10|20")');
  });

  it('should still open a tilde fence whose info string has a backtick', () => {
    const input = '~~~ `md`\n![a](a.png =1x2)\n~~~';
    const result = preprocessMarkdown(input);
    expect(result).toBe(input);
  });

  it('should recognise fences in a note with CRLF or CR line endings', () => {
    // marked normalises line endings to \n right after this hook
    expect(preprocessMarkdown('```\r\n![a](a.png =1x2)\r\n```')).toBe(
      '```\n![a](a.png =1x2)\n```',
    );
    expect(preprocessMarkdown('```\r![a](a.png =1x2)\r```')).toBe(
      '```\n![a](a.png =1x2)\n```',
    );
  });

  it('should not treat a newline after the opening paren as sizing syntax', () => {
    // the live editor matches a single line, so a multi-line image stays raw
    const input = '![alt](\nurl.png =10x20)';
    const result = preprocessMarkdown(input);
    expect(result).toBe(input);
  });

  it('should not treat a CR or CRLF after the opening paren as sizing syntax', () => {
    // CodeMirror breaks the line at a lone \r too; preprocessMarkdown turns
    // both into \n before matching, so the image is left raw, not sized
    expect(preprocessMarkdown('![alt](\rurl.png =10x20)')).toBe(
      '![alt](\nurl.png =10x20)',
    );
    expect(preprocessMarkdown('![alt](\r\nurl.png =10x20)')).toBe(
      '![alt](\nurl.png =10x20)',
    );
  });

  it('should preserve other markdown content', () => {
    const input = '# Header\n\n![img](url.png =50x50)\n\nParagraph';
    const result = preprocessMarkdown(input);
    expect(result).toBe('# Header\n\n![img](url.png "50|50")\n\nParagraph');
  });

  it('should handle a leading space before the url, like the live editor does (#10153)', () => {
    const input = '![alt]( url.png =10x20)';
    const result = preprocessMarkdown(input);
    expect(result).toBe('![alt](url.png "10|20")');
  });
});

describe('escapeHtmlAttr', () => {
  it('should escape the five significant HTML attribute characters', () => {
    expect(escapeHtmlAttr(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });

  it('should escape & first so existing entities are not double-broken', () => {
    expect(escapeHtmlAttr('a & "b"')).toBe('a &amp; &quot;b&quot;');
  });

  it('should leave safe values unchanged', () => {
    expect(escapeHtmlAttr('blob:https://app/abc-123')).toBe('blob:https://app/abc-123');
  });
});

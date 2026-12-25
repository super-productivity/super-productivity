import type { SyntaxNode } from '@lezer/common';
import { taskMarkerToggleFor } from '../ui/inline-markdown/live-markdown/live-markdown-ranges';
import { markdownLanguage } from '../ui/inline-markdown/live-markdown/markdown-language';

/**
 * Unchecks every checklist item of a markdown note, e.g. to start the daily
 * summary's end-of-day ritual list fresh each day.
 *
 * Uses the notes editor's own checklist matcher, so every line it shows as a
 * checkbox is reset: `*`, `+` and numbered items, `[X]` and quoted items too,
 * not only `- [x] `. Other lines are left untouched.
 */
export const unToggleCheckboxesInMarkdownTxt = (txt: string): string => {
  const tree = markdownLanguage.parser.parse(txt);
  let lineStart = 0;

  return txt
    .split('\n')
    .map((line) => {
      const toggle = taskMarkerToggleFor(line);
      const start = lineStart;
      lineStart += line.length + 1;
      if (!toggle || toggle.nextChar !== ' ') {
        return line;
      }

      for (
        let node: SyntaxNode | null = tree.resolveInner(start + toggle.offset, 1);
        node;
        node = node.parent
      ) {
        if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
          return line;
        }
      }
      return line.slice(0, toggle.offset) + ' ' + line.slice(toggle.offset + 1);
    })
    .join('\n');
};

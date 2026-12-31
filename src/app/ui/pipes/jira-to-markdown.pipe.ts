import { Pipe, PipeTransform } from '@angular/core';

/**
 * Matches text between two `marker`s the way Jira does: a marker next to a letter
 * or digit on its outer side is plain text, as in `C++` or `snake_case_name`.
 */
const createEmphasisRegex = (marker: '_' | '+'): RegExp => {
  const word = '\\p{L}\\p{N}';
  const inWordMarker = `(?<=[${word}])[${marker}](?=[${word}])`;
  return new RegExp(
    `(?<![${word}${marker}])[${marker}](?!\\s)` +
      `((?:[^${marker}\\r\\n]|${inWordMarker})+)` +
      `[${marker}](?![${word}${marker}])`,
    'gu',
  );
};

const ITALIC_RE = createEmphasisRegex('_');
const INSERT_RE = createEmphasisRegex('+');

// Code block (any same-line parameters such as title=… are dropped; `[^}\n]*`
// instead of a repeated `name=.+?` group avoids exponential backtracking,
// CodeQL #82), pre-formatted text and monospaced text
const CODE_RE =
  /\{code(?::([a-z]+))?(?:[:|][^}\n]*)?\}([^]*?)\n?\{code\}|\{noformat\}([^]*?)\{noformat\}|\{\{([^}]+)\}\}/g;

// Private use character that wraps the index of a code part, so no markup rule matches it
const CODE_MARK = '\uE000';
const CODE_PLACEHOLDER_RE = /\uE000(\d+)\n?\uE000/g;

/**
 * Converts JIRA wiki markup to Markdown.
 * Inlined from jira2md to avoid bundling its CommonJS `marked` dependency.
 */
const jiraToMarkdown = (str: string): string => {
  // Code must reach the output unchanged, so it is put back after all other rules ran.
  const codeParts: string[] = [];
  const withoutCode = str
    .replaceAll(CODE_MARK, '')
    .replace(
      CODE_RE,
      (_, lang?: string, code?: string, preformatted?: string, monospaced?: string) => {
        if (code !== undefined) {
          codeParts.push(`\`\`\`${lang ?? ''}${code}\n\`\`\``);
        } else if (preformatted !== undefined) {
          codeParts.push(`\`\`\`${preformatted}\`\`\``);
        } else {
          codeParts.push(`\`${monospaced}\``);
        }
        const index = codeParts.length - 1;
        // Keep a line break, so that single-line rules still stop at multi-line code.
        const lineBreak = codeParts[index].includes('\n') ? '\n' : '';
        return `${CODE_MARK}${index}${lineBreak}${CODE_MARK}`;
      },
    );
  return (
    convertMarkup(withoutCode)
      // In a table row, Markdown splits cells at an unescaped `|` even inside code.
      .replace(/^\|.*$/gm, (row) =>
        row.replace(CODE_PLACEHOLDER_RE, (_, index: string) =>
          codeParts[+index].replace(/\|/g, '\\|'),
        ),
      )
      .replace(CODE_PLACEHOLDER_RE, (_, index: string) => codeParts[+index])
  );
};

const convertMarkup = (str: string): string =>
  str
    // Un-ordered lists (JIRA: * for bullets)
    .replace(/^[ \t]*(\*+)\s+/gm, (_, stars: string) => {
      return '  '.repeat(stars.length - 1) + '* ';
    })
    // Ordered lists (JIRA: # for numbered)
    .replace(/^[ \t]*(#+)\s+/gm, (_, nums: string) => {
      return '  '.repeat(nums.length - 1) + '1. ';
    })
    // Headers 1-6
    .replace(/^h([1-6])\.(.*)$/gm, (_, level: string, content: string) => {
      return '#'.repeat(parseInt(level)) + content;
    })
    // Bold (intentionally lazy to handle multiple bold spans per line)
    .replace(/\*(\S.*?)\*/g, '**$1**')
    // Italic
    .replace(ITALIC_RE, '*$1*')
    // Inserts
    .replace(INSERT_RE, '<ins>$1</ins>')
    // Superscript
    .replace(/\^([^^]*)\^/g, '<sup>$1</sup>')
    // Subscript
    .replace(/~([^~]*)~/g, '<sub>$1</sub>')
    // Strikethrough (`(?<!\s)` starts a match only at the first space of a run;
    // retrying from every space backtracks cubically on a long unclosed run)
    .replace(/(?<!\s)(\s+)-(\S+.*?\S)-(\s+)/g, '$1~~$2~~$3')
    // Unclosed pre-formatted text
    .replace(/{noformat}/g, '```')
    // Un-named Links
    .replace(/\[([^|]+?)\]/g, '<$1>')
    // Images
    .replace(/!(.+)!/g, '![]($1)')
    // Named Links (after its first character the text stops at a `|` or at a `[`
    // not right before one; a `.+?` text backtracks cubically on unclosed links)
    .replace(/\[(.(?:(?!\||\[[^|]).)*)\|(.+?)\]/g, '[$1]($2)')
    // Single Paragraph Blockquote
    .replace(/^bq\.\s+/gm, '> ')
    // Remove color: unsupported in md
    .replace(/\{color:[^}]+\}([^]*)\{color\}/gm, '$1')
    // panel into table
    .replace(
      /\{panel:title=([^}]*)\}\n?([^]*?)\n?\{panel\}/gm,
      '\n| $1 |\n| --- |\n| $2 |',
    )
    // table header (a line from `||` to `||`; a repeated `(\|\|.*?)+` group
    // backtracks exponentially on long runs of bars, CodeQL #83)
    .replace(/^[ \t]*(\|\|.*\|\|)[ \t]*$/gm, (_, headers: string) => {
      const singleBarred = headers.replace(/\|\|/g, '|');
      return '\n' + singleBarred + '\n' + singleBarred.replace(/\|[^|]+/g, '| --- ');
    })
    // remove leading-space of table headers and rows
    .replace(/^[ \t]*\|/gm, '|');

@Pipe({ name: 'jiraToMarkdown' })
export class JiraToMarkdownPipe implements PipeTransform {
  transform(value: string): string {
    if (!value) {
      return value;
    }
    return jiraToMarkdown(value);
  }
}

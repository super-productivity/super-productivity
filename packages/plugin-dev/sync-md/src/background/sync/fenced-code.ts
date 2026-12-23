import { getIndentColumns } from './indentation';

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;

/**
 * The line that ends the code starting at the given one, or -1. Code that has no end yet
 * would hide every task below it, and it can't reach beyond the task it is indented below.
 */
const findEnd = (lines: string[], start: number): number => {
  const [, fence, info] = lines[start].match(FENCE) ?? [];
  // With backticks further on in the line it is code within a sentence.
  if (!fence || (fence[0] === '`' && info.includes('`'))) {
    return -1;
  }
  const indent = getIndentColumns(lines[start]);
  for (let line = start + 1; line < lines.length; line++) {
    const [, end, rest] = lines[line].match(FENCE) ?? [];
    if (end?.startsWith(fence) && !rest.trim()) {
      return line;
    }
    if (lines[line].trim() && getIndentColumns(lines[line]) < indent) {
      return -1;
    }
  }
  return -1;
};

/** Empty the lines of fenced code, because what looks like a task in there is an example. */
export const blankFencedCode = (lines: string[]): string[] => {
  const result = [...lines];
  for (let line = 0; line < lines.length; line++) {
    const end = findEnd(lines, line);
    if (end > line) {
      result.fill('', line, end + 1);
      line = end;
    }
  }
  return result;
};

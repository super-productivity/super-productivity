const TAB_WIDTH = 4;

/** Width of the leading whitespace; a tab reaches to the next multiple of four. */
export const getIndentColumns = (text: string): number => {
  let columns = 0;
  for (const char of text) {
    if (char === '\t') {
      columns += TAB_WIDTH - (columns % TAB_WIDTH);
    } else if (char === ' ') {
      columns++;
    } else {
      break;
    }
  }
  return columns;
};

/** Remove the indentation that all lines share; what is left of it becomes spaces. */
export const dedent = (lines: string[]): string[] => {
  const shared = Math.min(
    ...lines.filter((line) => line.trim()).map((line) => getIndentColumns(line)),
  );
  return lines.map((line) =>
    line.trim()
      ? ' '.repeat(getIndentColumns(line) - shared) + line.replace(/^[ \t]+/, '')
      : '',
  );
};

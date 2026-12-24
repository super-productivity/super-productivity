/**
 * Flattens an issue body (markdown, HTML or Jira headings) to one plain line
 * for the collapsed issue header, so issue templates don't preview as
 * `<!-- … -->` or `## …`. Code-like text stays: `__init__`, `5*60`,
 * `Map<String, Integer>`.
 */
export const toPreviewText = (src: string): string =>
  // Only the start is shown; the cap bounds the regex work on huge bodies.
  src
    .slice(0, 4000)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?\/?>/gi, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(
      /^[ \t]*(?:#{1,6}|h[1-6]\.|>|[-*+]|\d{1,3}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm,
      '',
    )
    .replace(/\*\*|`+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Offline MathJax LaTeX → SVG renderer and delimiter regex helpers for Doc Mode.
 *
 * Uses MathJax's TeX input jax (`AllPackages`), SVG output jax with
 * `fontCache: 'none'` (so each `<svg>` is self-contained with inline paths),
 * and `liteAdaptor` (works in both browser iframe and Node unit tests).
 */

import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import type { MathDocument } from 'mathjax-full/js/core/MathDocument.js';
import type { LiteDocument } from 'mathjax-full/js/adaptors/lite/Document.js';
import type { LiteElement } from 'mathjax-full/js/adaptors/lite/Element.js';
import type { LiteText } from 'mathjax-full/js/adaptors/lite/Text.js';
import type { LiteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';

export interface MathRenderResult {
  html: string;
  isError: boolean;
}

/**
 * Pandoc-style inline `$...$` regex for TipTap InputRule (anchored at cursor).
 * Requires non-whitespace, non-`$` immediately after opening `$` and before
 * closing `$`, excludes escaped `\$` and `$$`, and stays single-line.
 */
export const INLINE_MATH_INPUT_REGEX = /(?:^|[^$\\])\$([^\s$](?:[^$\n]*?[^\s$])?)\$$/;

/** Global variant of `INLINE_MATH_INPUT_REGEX` for TipTap PasteRule. */
export const INLINE_MATH_PASTE_REGEX = /(?:^|[^$\\])\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g;

/** Block `$$<latex>$$` typed inline on a single line. */
export const BLOCK_MATH_INPUT_REGEX = /^\$\$([^$]+)\$\$$/;

/** Opening `$$ ` at the start of a line to open an empty equation editor. */
export const BLOCK_MATH_OPEN_INPUT_REGEX = /^\$\$\s$/;

/** Global block `$$...$$` (including multiline) for TipTap PasteRule. */
export const BLOCK_MATH_PASTE_REGEX = /\$\$([\s\S]+?)\$\$/g;

/**
 * Extract the LaTeX body and leading non-`$` prefix length from an inline math
 * regex match so InputRule/PasteRule replacement preserves any character
 * matched before the opening `$`.
 */
export const parseInlineMathMatch = (
  match: RegExpMatchArray,
): { latex: string; prefixLen: number } | null => {
  const latex = match[1];
  if (!latex) return null;
  const prefixLen = match[0].startsWith('$') ? 0 : 1;
  return { latex, prefixLen };
};

interface MathJaxState {
  adaptor: LiteAdaptor;
  svg: SVG<LiteElement, LiteText, LiteDocument>;
  mathDocument: MathDocument<LiteElement, LiteText, LiteDocument>;
}

let cachedState: MathJaxState | null = null;

const getMathJax = (): MathJaxState => {
  if (cachedState) return cachedState;
  const adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  const tex = new TeX<LiteElement, LiteText, LiteDocument>({
    packages: AllPackages,
  });
  const svg = new SVG<LiteElement, LiteText, LiteDocument>({
    fontCache: 'none',
  });
  const mathDocument = mathjax.document('', {
    InputJax: tex,
    OutputJax: svg,
  }) as MathDocument<LiteElement, LiteText, LiteDocument>;
  cachedState = { adaptor, svg, mathDocument };
  return cachedState;
};

/**
 * Render a LaTeX expression to an inline `<mjx-container>` containing `<svg>`.
 * Returns `{ html: '', isError: false }` for empty/whitespace-only input, and
 * sets `isError: true` if MathJax emits an error node or throws.
 */
export const renderLatexToSvg = (latex: string, display: boolean): MathRenderResult => {
  const trimmed = latex.trim();
  if (!trimmed) {
    return { html: '', isError: false };
  }
  try {
    const { adaptor, mathDocument } = getMathJax();
    const node = mathDocument.convert(trimmed, { display }) as LiteElement;
    const html = adaptor.outerHTML(node);
    const isError =
      html.includes('data-mjx-error') || html.includes('data-mml-node="merror"');
    return { html, isError };
  } catch {
    return { html: '', isError: true };
  }
};

/**
 * Return MathJax's SVG output stylesheet CSS so the host iframe can inject it
 * once into `<head>`.
 */
export const getMathJaxStylesheet = (): string => {
  const { adaptor, svg, mathDocument } = getMathJax();
  return adaptor.textContent(svg.styleSheet(mathDocument));
};

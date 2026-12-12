/**
 * Unit tests for `math-render.ts` (MathJax SVG rendering and delimiter regexes).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_MATH_INPUT_REGEX,
  BLOCK_MATH_OPEN_INPUT_REGEX,
  BLOCK_MATH_PASTE_REGEX,
  INLINE_MATH_INPUT_REGEX,
  INLINE_MATH_PASTE_REGEX,
  getMathJaxStylesheet,
  parseInlineMathMatch,
  renderLatexToSvg,
} from './math-render';

/* -------------------------------------------------------------------------- */
/* renderLatexToSvg & stylesheet                                               */
/* -------------------------------------------------------------------------- */

test('renderLatexToSvg: renders inline equation to SVG', () => {
  const res = renderLatexToSvg('E = mc^2', false);
  assert.equal(res.isError, false);
  assert.match(res.html, /<mjx-container\b/);
  assert.match(res.html, /<svg\b/);
  assert.ok(!res.html.includes('display="true"'));
});

test('renderLatexToSvg: renders display block equation with display="true"', () => {
  const res = renderLatexToSvg('\\frac{a}{b}', true);
  assert.equal(res.isError, false);
  assert.match(res.html, /<mjx-container\b[^>]*display="true"/);
  assert.match(res.html, /<svg\b/);
});

test('renderLatexToSvg: empty or whitespace input returns empty non-error result', () => {
  assert.deepEqual(renderLatexToSvg('', false), { html: '', isError: false });
  assert.deepEqual(renderLatexToSvg('   \n\t ', true), { html: '', isError: false });
});

test('renderLatexToSvg: invalid LaTeX sets isError without throwing', () => {
  const res = renderLatexToSvg('\\frac{1}', true);
  assert.equal(res.isError, true);
});

test('getMathJaxStylesheet: returns non-empty CSS containing mjx-container', () => {
  const css = getMathJaxStylesheet();
  assert.ok(css.length > 0);
  assert.match(css, /mjx-container/);
});

/* -------------------------------------------------------------------------- */
/* Inline delimiter regex + parseInlineMathMatch                               */
/* -------------------------------------------------------------------------- */

test('INLINE_MATH_INPUT_REGEX: matches valid inline equations with prefixLen', () => {
  const m1 = '$x$'.match(INLINE_MATH_INPUT_REGEX);
  assert.ok(m1);
  assert.deepEqual(parseInlineMathMatch(m1), { latex: 'x', prefixLen: 0 });

  const m2 = '$a + b$'.match(INLINE_MATH_INPUT_REGEX);
  assert.ok(m2);
  assert.deepEqual(parseInlineMathMatch(m2), { latex: 'a + b', prefixLen: 0 });

  const m3 = 'foo $x$'.match(INLINE_MATH_INPUT_REGEX);
  assert.ok(m3);
  assert.deepEqual(parseInlineMathMatch(m3), { latex: 'x', prefixLen: 1 });
});

test('INLINE_MATH_INPUT_REGEX & PASTE_REGEX: reject false positives', () => {
  const nonMatches = ['$$', '$$x$', '\\$100$', '$ 5 + 5 $', '$5 and $10'];
  for (const text of nonMatches) {
    assert.equal(
      INLINE_MATH_INPUT_REGEX.test(text),
      false,
      `input regex should not match: ${text}`,
    );
    const pasteMatches = [...text.matchAll(INLINE_MATH_PASTE_REGEX)];
    assert.equal(pasteMatches.length, 0, `paste regex should not match: ${text}`);
  }
});

test('INLINE_MATH_PASTE_REGEX: finds multiple inline equations in pasted text', () => {
  const matches = [...'Let $a=1$ and $b=2$.'.matchAll(INLINE_MATH_PASTE_REGEX)].map((m) =>
    parseInlineMathMatch(m),
  );
  assert.deepEqual(matches, [
    { latex: 'a=1', prefixLen: 1 },
    { latex: 'b=2', prefixLen: 1 },
  ]);
});

/* -------------------------------------------------------------------------- */
/* Block delimiter regexes                                                     */
/* -------------------------------------------------------------------------- */

test('BLOCK_MATH_INPUT_REGEX: matches $$<latex>$$ at line level', () => {
  const m = '$$x^2 + y^2 = z^2$$'.match(BLOCK_MATH_INPUT_REGEX);
  assert.ok(m);
  assert.equal(m[1], 'x^2 + y^2 = z^2');
  assert.equal(BLOCK_MATH_INPUT_REGEX.test('$$$$'), false);
  assert.equal(BLOCK_MATH_INPUT_REGEX.test('prefix $$x$$'), false);
});

test('BLOCK_MATH_OPEN_INPUT_REGEX: matches "$$ " at start of line', () => {
  assert.equal(BLOCK_MATH_OPEN_INPUT_REGEX.test('$$ '), true);
  assert.equal(BLOCK_MATH_OPEN_INPUT_REGEX.test('$$'), false);
  assert.equal(BLOCK_MATH_OPEN_INPUT_REGEX.test('text $$ '), false);
});

test('BLOCK_MATH_PASTE_REGEX: matches single-line and multiline $$...$$', () => {
  const pasted = 'Before\n$$\n\\int_0^1 x\\,dx\n$$\nAfter $$a+b$$';
  const matches = [...pasted.matchAll(BLOCK_MATH_PASTE_REGEX)].map((m) => m[1].trim());
  assert.deepEqual(matches, ['\\int_0^1 x\\,dx', 'a+b']);
});

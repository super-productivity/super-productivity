/**
 * ESLint rule: require-ime-check
 *
 * Code that acts on Enter in a text field must first ask `isImeKeyEvent(ev)`.
 *
 * Why: Japanese, Chinese and Korean are typed through an input method, and Enter
 * confirms the word there. A field that takes that Enter as "done" saves half a
 * text. The check was written by hand at 13 places; the Schedule had none, and
 * the subtask field had `isComposing` only, which misses Safari (key code 229).
 *
 * Flagged:
 *   - `x.key === 'Enter'` (also `!==`, `.code`, and `case 'Enter'`) when no
 *     enclosing function calls `isImeKeyEvent()`
 *   - any `.isComposing`: half of the check, use `isImeKeyEvent()`
 *
 * Not flagged: Enter together with Space (`' '` or 'Space'), which is how a
 * button is worked, not a text field.
 *
 * Deliberately NOT detected: `keyCode === 13` (an IME sends 229 there, so it is
 * safe), a key copied to a variable first, and `(keydown.enter)` in a template,
 * which `no-restricted-syntax` covers in eslint.config.js.
 */
const HELPER = 'isImeKeyEvent';
const SPACE_KEYS = new Set([' ', 'Space']);

const isKeyRead = (node) =>
  node.type === 'MemberExpression' &&
  !node.computed &&
  (node.property.name === 'key' || node.property.name === 'code');

/** The key name in `x.key === 'Enter'`, or null. */
const comparedKey = (node) => {
  if (node.type !== 'BinaryExpression' || !/^[!=]==?$/.test(node.operator)) return null;
  const { left, right } = node;
  if (isKeyRead(left) && right.type === 'Literal') return right.value;
  if (isKeyRead(right) && left.type === 'Literal') return left.value;
  return null;
};

const isFunction = (node) =>
  node.type === 'FunctionDeclaration' ||
  node.type === 'FunctionExpression' ||
  node.type === 'ArrowFunctionExpression';

/** `… || ev.key === ' '` or `… && ev.key !== ' '` right next to the comparison. */
const isPairedWithSpace = (node) => {
  const { parent } = node;
  return (
    parent.type === 'LogicalExpression' &&
    [parent.left, parent.right].some((side) => SPACE_KEYS.has(comparedKey(side)))
  );
};

/** `case ' ':` and `case 'Enter':` that share one body. */
const isCaseSharedWithSpace = (node) => {
  const { cases } = node.parent;
  const isSpaceCase = (c) => !!c && !!c.test && SPACE_KEYS.has(c.test.value);
  const i = cases.indexOf(node);
  const previous = cases[i - 1];
  return (
    (isSpaceCase(previous) && !previous.consequent.length) ||
    (isSpaceCase(cases[i + 1]) && !node.consequent.length)
  );
};

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require isImeKeyEvent() before acting on Enter in a text field',
      category: 'Possible Errors',
      recommended: false,
    },
    messages: {
      missingCheck:
        'This Enter can be the one that confirms a Japanese or Chinese word. Return early on isImeKeyEvent(ev) (src/app/util/is-ime-key-event.ts). If no text can be typed here, disable this line and say why.',
      useHelper:
        '`isComposing` alone misses Safari. Use isImeKeyEvent(ev) (src/app/util/is-ime-key-event.ts).',
    },
    schema: [],
  },

  create(context) {
    const sourceCode = context.sourceCode;
    // Reported at the end: the call can stand after the comparison.
    const enters = [];
    const checkedFunctions = new Set();

    const enclosingFunctions = (node) => sourceCode.getAncestors(node).filter(isFunction);

    return {
      BinaryExpression(node) {
        if (comparedKey(node) === 'Enter' && !isPairedWithSpace(node)) enters.push(node);
      },
      SwitchCase(node) {
        if (
          node.test?.value === 'Enter' &&
          isKeyRead(node.parent.discriminant) &&
          !isCaseSharedWithSpace(node)
        ) {
          enters.push(node);
        }
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === HELPER) {
          const innermost = enclosingFunctions(node).at(-1);
          if (innermost) checkedFunctions.add(innermost);
        }
      },
      MemberExpression(node) {
        if (!node.computed && node.property.name === 'isComposing') {
          context.report({ node, messageId: 'useHelper' });
        }
      },
      'Program:exit'() {
        for (const node of enters) {
          if (!enclosingFunctions(node).some((fn) => checkedFunctions.has(fn))) {
            context.report({ node, messageId: 'missingCheck' });
          }
        }
      },
    };
  },
};

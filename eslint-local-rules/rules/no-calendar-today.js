/**
 * ESLint rule: no-calendar-today
 *
 * "What day is it?" must be answered with the app's day, never the calendar day.
 *
 * Why: users can let the next day start after midnight (`startOfNextDay`). Until
 * then, time tracking, Today and the summary use the previous date, so code that
 * asks `getDbDateStr()` writes to, or looks at, a different day. It is only wrong
 * between midnight and that hour, which is why it keeps coming back unnoticed.
 *
 * Flagged: `getDbDateStr()` and `<anything>.todayStr(...)` for the current moment:
 *   - no argument (only `getDbDateStr`; `DateService.todayStr()` is the right call)
 *   - `Date.now()`, `new Date()`, `new Date(Date.now())`
 *   - a variable or a parameter default that is initialised from one of these and
 *     never reassigned, also after `setDate()`: a "yesterday" counted back from the
 *     calendar day is off by one in the same way. `todayStr(date)` does not shift
 *     its argument, so it has the same trap.
 *
 * Allowed: the fallback in `<...>.todayStr ?? getDbDateStr()`. Reducers get the
 * app's day from the state and need some value when that slice is missing.
 *
 * Not detected: a date that arrives through a parameter without a default, a
 * property, or a helper's return value, and arithmetic or a conversion on the
 * current time, such as `new Date().getTime()`.
 */

const MESSAGE_HINT =
  'Use DateService.todayStr() or getLogicalTodayDate(). Pure functions take the day, or startOfNextDayDiffMs, as an argument.';

/** `Date.now()`, `new Date()` or `new Date(<one of these>)`. */
const isClockExpression = (node, scope, seen) => {
  if (!node) return false;
  if (node.type === 'NewExpression') {
    return (
      node.callee.type === 'Identifier' &&
      node.callee.name === 'Date' &&
      (node.arguments.length === 0 ||
        (node.arguments.length === 1 && isCurrentMoment(node.arguments[0], scope, seen)))
    );
  }
  return (
    node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    node.callee.object.type === 'Identifier' &&
    node.callee.object.name === 'Date' &&
    node.callee.property.name === 'now'
  );
};

const findVariable = (scope, name) => {
  for (let s = scope; s; s = s.upper) {
    const found = s.set.get(name);
    if (found) return found;
  }
  return null;
};

/** The value a variable or parameter starts with, if it is never reassigned. */
const getOnlyValue = (variable) => {
  if (!variable || variable.defs.length !== 1) return null;
  if (variable.references.some((ref) => ref.isWrite() && !ref.init)) return null;
  const { type, node, name } = variable.defs[0];
  if (type === 'Variable') return node.id === name ? node.init : null;
  if (type === 'Parameter' && name.parent.type === 'AssignmentPattern') {
    return name.parent.left === name ? name.parent.right : null;
  }
  return null;
};

/** `seen` ends a cycle such as `const a = new Date(a)`. */
const isCurrentMoment = (node, scope, seen = new Set()) => {
  if (node.type !== 'Identifier') return isClockExpression(node, scope, seen);
  const variable = findVariable(scope, node.name);
  if (seen.has(variable)) return false;
  seen.add(variable);
  const value = getOnlyValue(variable);
  return !!value && isCurrentMoment(value, variable.scope, seen);
};

/** `todayStr`, `x.todayStr`, `x?.todayStr`, `this._todayStr()`, `a ?? x.todayStr` */
const isTodayStr = (node) => {
  switch (node.type) {
    case 'ChainExpression':
      return isTodayStr(node.expression);
    case 'CallExpression':
      return isTodayStr(node.callee);
    case 'MemberExpression':
      return !node.computed && isTodayStr(node.property);
    case 'LogicalExpression':
      return isTodayStr(node.right);
    case 'Identifier':
      return /^_?todayStr$/.test(node.name);
    default:
      return false;
  }
};

const isFallbackForTodayStr = (node) =>
  node.parent.type === 'LogicalExpression' &&
  node.parent.operator !== '&&' &&
  node.parent.right === node &&
  isTodayStr(node.parent.left);

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: "Ask for the app's day, not the calendar day",
      category: 'Possible Errors',
      recommended: false,
    },
    messages: {
      calendarToday: `This is the calendar day. Between midnight and the configured start of the next day the app is still on the day before. ${MESSAGE_HINT}`,
    },
    schema: [],
  },

  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        const isDayKeyFn = callee.type === 'Identifier' && callee.name === 'getDbDateStr';
        const isTodayStrMethod =
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.property.name === 'todayStr';
        if (!isDayKeyFn && !isTodayStrMethod) return;

        const [arg] = node.arguments;
        const isForNow = arg
          ? isCurrentMoment(arg, context.sourceCode.getScope(node))
          : isDayKeyFn;
        if (isForNow && !isFallbackForTodayStr(node)) {
          context.report({ node, messageId: 'calendarToday' });
        }
      },
    };
  },
};

/**
 * Tests for no-calendar-today ESLint rule
 */
const { RuleTester } = require('eslint');
const rule = require('./no-calendar-today');

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const errors = [{ messageId: 'calendarToday' }];

ruleTester.run('no-calendar-today', rule, {
  valid: [
    // The app's day
    `const day = this._dateService.todayStr();`,
    `const d = this._dateService.getLogicalTodayDate(); d.setDate(d.getDate() - 1); getDbDateStr(d);`,
    `getDbDateStr(new Date(Date.now() - startOfNextDayDiffMs));`,
    // The day of some other moment
    `getDbDateStr(task.dueWithTime);`,
    `getDbDateStr(new Date(task.created));`,
    `this._dateService.todayStr(day);`,
    `const f = (now) => getDbDateStr(now);`,
    `const now = Date.now(); getDbDateStr(now - startOfNextDayDiffMs);`,
    `let day = new Date(); day = new Date(task.created); getDbDateStr(day);`,
    `const { now } = Date; getDbDateStr(now);`,
    // Fallback in a reducer when the state slice is missing
    `const todayStr = state[appStateFeatureKey]?.todayStr ?? getDbDateStr();`,
    `const todayStr = capturedToday ?? state[appStateFeatureKey]?.todayStr ?? getDbDateStr();`,
    `const cfg = { todayStr: this._todayStr() || getDbDateStr(new Date()) };`,
    // Resolving the variable must end
    `const a = new Date(b); const b = new Date(a); getDbDateStr(a);`,
    `const a = new Date(a); getDbDateStr(a);`,
  ],

  invalid: [
    { code: `const todayStr = getDbDateStr();`, errors },
    { code: `getDbDateStr(Date.now());`, errors },
    { code: `getDbDateStr(new Date());`, errors },
    { code: `getDbDateStr(new Date(Date.now()));`, errors },
    // The shape of the two places in the archive service
    { code: `const now = Date.now(); sort({ todayStr: getDbDateStr(now) });`, errors },
    { code: `const now = Date.now(); getDbDateStr(new Date(now));`, errors },
    { code: `const now = Date.now(); const d = new Date(now); getDbDateStr(d);`, errors },
    { code: `const f = (now = new Date()) => getDbDateStr(now);`, errors },
    // A yesterday counted back from the calendar day
    {
      code: `const y = new Date(); y.setDate(y.getDate() - 1); getDbDateStr(y);`,
      errors,
    },
    // DateService.todayStr() does not shift its argument
    { code: `this._dateService.todayStr(Date.now());`, errors },
    {
      code: `const y = new Date(); y.setDate(y.getDate() - 1); this._dateService.todayStr(y);`,
      errors,
    },
    // Only a missing todayStr excuses the fallback
    { code: `const day = task.dueDay ?? getDbDateStr();`, errors },
    { code: `const day = getDbDateStr() ?? state.todayStr;`, errors },
  ],
});

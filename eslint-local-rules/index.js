/**
 * Local ESLint rules for Super Productivity.
 *
 * These rules are loaded by eslint-plugin-local-rules and configured (all as
 * 'error') per file glob in the flat config, `eslint.config.js`.
 */
module.exports = {
  'require-hydration-guard': require('./rules/require-hydration-guard'),
  'no-actions-in-effects': require('./rules/no-actions-in-effects'),
  'no-multi-entity-effect': require('./rules/no-multi-entity-effect'),
  'no-adapter-in-tx': require('./rules/no-adapter-in-tx'),
  'require-frontier-report-on-ops-append': require('./rules/require-frontier-report-on-ops-append'),
  'require-text-locale': require('./rules/require-text-locale'),
  'no-user-content-in-logs': require('./rules/no-user-content-in-logs'),
  'no-calendar-today': require('./rules/no-calendar-today'),
  'no-sibling-feature-ui': require('./rules/no-sibling-feature-ui'),
  'require-ime-check': require('./rules/require-ime-check'),
};

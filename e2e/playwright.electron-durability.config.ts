import { defineConfig } from '@playwright/test';
import electronConfig from './playwright.electron.config';

// Scheduling barriers wrap real services through Angular's development debug
// API. No such access is added to production: buildFrontend:dev -- --base-href ./.
export default defineConfig({
  ...electronConfig,
  testIgnore: [],
  testMatch: [
    '**/update-stopwatch-cutoff.spec.ts',
    '**/update-close-attempt.spec.ts',
    '**/update-preparation-cancel.spec.ts',
    '**/update-task-cutoff.spec.ts',
    '**/update-consent-durability.spec.ts',
  ],
  outputDir: '../.tmp/electron-durability-results',
});

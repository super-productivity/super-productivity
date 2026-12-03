import { defineConfig } from '@playwright/test';

// Requires buildFrontend:prod:es6 + electron:build. On Linux run under Xvfb;
// ELECTRON_PATH can select a platform-provided Electron executable.
export default defineConfig({
  testDir: './electron',
  // These scheduling regressions need the existing Angular development debug
  // API; run them explicitly with playwright.electron-durability.config.ts.
  testIgnore: [
    '**/update-stopwatch-cutoff.spec.ts',
    '**/update-close-attempt.spec.ts',
    '**/update-preparation-cancel.spec.ts',
    '**/update-task-cutoff.spec.ts',
    '**/update-consent-durability.spec.ts',
  ],
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: 'line',
  outputDir: '../.tmp/electron-e2e-results',
});

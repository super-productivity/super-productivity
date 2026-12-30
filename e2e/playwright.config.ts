import { defineConfig, devices } from '@playwright/test';
import path from 'path';
import os from 'os';

const IS_WEBKIT_SMOKE_ENABLED = process.env.E2E_WEBKIT_SMOKE === 'true';
// Playwright rejects non-integer or negative worker counts; fall back instead.
const parsedWorkers = Number(process.env.E2E_WORKERS);
const envWorkers =
  Number.isInteger(parsedWorkers) && parsedWorkers > 0 ? parsedWorkers : undefined;
// Playwright's runtime descriptor includes `screen`, but its type omits it.
const IPHONE_13 = devices['iPhone 13'] as (typeof devices)['iPhone 13'] & {
  screen: { width: number; height: number };
};
const DOWNLOADS_PATH = path.join(
  __dirname,
  '..',
  '.tmp',
  'e2e-test-results',
  'downloads',
);

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: path.join(__dirname, 'tests'),
  /* Global setup */
  globalSetup: require.resolve(path.join(__dirname, 'global-setup')),
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /*
   * Keep retries disabled so E2E failures expose determinism problems instead
   * of being hidden by a later passing attempt.
   */
  retries: 0,
  // Reduce worker count to avoid resource contention causing flakiness
  // Lower worker count improves stability by reducing parallel execution stress
  // E2E_WORKERS lets parallel agent sessions cap their share of the machine.
  workers:
    envWorkers ||
    (process.env.CI
      ? Math.min(3, os.cpus().length)
      : Math.min(12, os.cpus().length - 1)) ||
    1,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: process.env.CI
    ? [
        [
          'html',
          {
            outputFolder: path.join(
              __dirname,
              '..',
              '.tmp',
              'e2e-test-results',
              'playwright-report',
            ),
            open: 'never',
          },
        ],
        [
          'junit',
          {
            outputFile: path.join(
              __dirname,
              '..',
              '.tmp',
              'e2e-test-results',
              'results.xml',
            ),
          },
        ],
      ]
    : process.env.PLAYWRIGHT_HTML_REPORT
      ? [
          [
            'html',
            {
              outputFolder: path.join(
                __dirname,
                '..',
                '.tmp',
                'e2e-test-results',
                'playwright-report',
              ),
              open: 'always',
            },
          ],
        ]
      : 'line',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:4242',

    /*
     * Pin the browser locale so navigator.language is deterministic across
     * machines. The app's "System default" date/time locale follows
     * navigator.language, and many tests assume en-GB (DD/MM/YYYY, 24h).
     */
    locale: 'en-GB',

    /* Collect trace on failure for better debugging. See https://playwright.dev/docs/trace-viewer */
    trace: 'retain-on-failure',

    /* Take screenshot on failure */
    screenshot: 'only-on-failure',

    /* Video on failure */
    video: 'retain-on-failure',

    /* Browser options */
    userAgent: 'PLAYWRIGHT',

    /* Navigation timeout - increased for stability */
    navigationTimeout: 30000,

    /* Action timeout - increased for stability with Angular */
    actionTimeout: 15000,
  },

  /* Configure projects for major browsers */
  projects: [
    {
      name: 'chromium',
      testIgnore: /mobile-webkit-smoke\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        contextOptions: {
          permissions: ['geolocation', 'notifications'],
          geolocation: { longitude: 0, latitude: 0 },
        },
        launchOptions: {
          downloadsPath: DOWNLOADS_PATH,
          args: [
            '--disable-dev-shm-usage',
            '--disable-browser-side-navigation',
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-extensions',
            '--disable-gpu', // Disable GPU for more stable headless execution
            '--disable-software-rasterizer',
            '--disable-background-timer-throttling', // Prevent timer throttling
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding',
            // On by default since Chrome 144, but Playwright 1.61 turns it off (1.63 does
            // not). Without it, a button whose icon was just replaced misses that the
            // mouse has left, and its tooltip stays open and covers the page.
            '--enable-blink-features=BoundaryEventDispatchTracksNodeRemoval',
          ],
        },
      },
    },

    ...(IS_WEBKIT_SMOKE_ENABLED
      ? [
          {
            name: 'mobile-webkit',
            testMatch: /mobile-webkit-smoke\.spec\.ts/,
            use: {
              browserName: 'webkit' as const,
              launchOptions: {
                downloadsPath: DOWNLOADS_PATH,
              },
              // The custom isolated-context fixture consumes contextOptions,
              // so keep the mobile/touch descriptor nested here.
              contextOptions: {
                viewport: IPHONE_13.viewport,
                screen: IPHONE_13.screen,
                userAgent: IPHONE_13.userAgent,
                deviceScaleFactor: IPHONE_13.deviceScaleFactor,
                isMobile: IPHONE_13.isMobile,
                hasTouch: IPHONE_13.hasTouch,
                locale: 'en-GB',
              },
            },
          },
        ]
      : []),
  ],

  /* Run your local dev server before starting the tests */
  /* When E2E_BASE_URL is set (e.g., when using Docker), skip starting the server */
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: process.env.CI
          ? 'npm run serveFrontend:e2e:prod'
          : 'npm run startFrontend:e2e',
        url: 'http://localhost:4242',
        reuseExistingServer: false,
        timeout: 2 * 60 * 1000,
        stdout: 'ignore', // Reduce log noise
        stderr: 'pipe',
      },

  /* Folder for test artifacts such as screenshots, videos, traces, etc. */
  outputDir: path.join(__dirname, '..', '.tmp', 'e2e-test-results', 'test-results'),

  /* Global timeout for each test - increased for Angular app stability
   * and mandatory encryption handling overhead in SuperSync tests */
  timeout: 180 * 1000,

  /* Global timeout for each assertion - increased for slow rendering */
  expect: {
    timeout: 20 * 1000,
  },

  /* Maximum test failures before stopping */
  maxFailures: process.env.CI ? undefined : 5,
});

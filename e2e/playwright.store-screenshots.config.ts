import { defineConfig } from '@playwright/test';
import path from 'path';
import {
  TABLET_VIEWPORTS,
  VIEWPORTS,
  type ViewportSpec,
} from './store-screenshots/matrix';

/**
 * Separate Playwright config for the screenshot pipeline. Each viewport in the
 * matrix becomes its own `project` so the same scenario specs run unmodified
 * at every required pixel size — Playwright launches one context per project
 * with the right viewport/deviceScaleFactor.
 *
 * Outputs land in `dist/screenshots/_master/<viewport>/<locale>/<theme>/`.
 *
 * Run all viewports:    npm run screenshots:capture
 * Run one viewport:     npx playwright test --config e2e/playwright.store-screenshots.config.ts --project=desktopMaster
 */
export default defineConfig({
  testDir: path.join(__dirname, 'store-screenshots', 'scenarios'),
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // Screenshots aren't flaky like e2e tests — failures should be investigated, not retried.
  retries: 0,
  workers: 1,
  reporter: 'line',

  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:4242',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    userAgent: 'PLAYWRIGHT-SCREENSHOTS',
    navigationTimeout: 45_000,
    actionTimeout: 20_000,
    launchOptions: {
      args: [
        '--disable-dev-shm-usage',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-extensions',
        '--disable-gpu',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--hide-scrollbars',
      ],
    },
  },

  // matrix.ts stores OUTPUT (physical) dimensions; Playwright multiplies CSS
  // viewport by deviceScaleFactor when capturing — so divide here.
  // testMatch routes desktop/mobile specs to the right project so we don't pay
  // the seed-import + browser-launch cost for tests that would just skip.
  projects: [
    ...(Object.entries(VIEWPORTS) as [string, ViewportSpec][]).map(([name, vp]) => {
      const dpr = vp.deviceScaleFactor ?? 1;
      const isMobile = vp.isMobile ?? false;
      const isTablet = (TABLET_VIEWPORTS as readonly string[]).includes(name);
      return {
        name,
        // Three-way split: tablets get their own spec because they render the
        // desktop layout but on a narrower / taller canvas than desktopMaster.
        testMatch: isTablet
          ? /scenarios\/tablet\/.+\.spec\.ts$/
          : isMobile
            ? /scenarios\/mobile\/.+\.spec\.ts$/
            : /scenarios\/desktop\/.+\.spec\.ts$/,
        use: {
          viewport: { width: vp.width / dpr, height: vp.height / dpr },
          deviceScaleFactor: dpr,
          isMobile,
          hasTouch: isMobile,
        },
      };
    }),
    // Homepage hero for super-productivity.com — not a store size, so it stays out
    // of VIEWPORTS and store builds never pick it up. A compact window keeps the
    // UI legible when the site scales it down. 1000×720 CSS @2x → 2000×1440.
    {
      name: 'landingHero',
      testMatch: /scenarios\/landing\/hero\.spec\.ts$/,
      use: { viewport: { width: 1000, height: 720 }, deviceScaleFactor: 2 },
    },
    // Homepage chapters (Boards, Focus, History): a tighter window than the hero
    // keeps task titles readable at the ~650 px the site shows them. 800×628 CSS
    // @2x → 1600×1256, the Boards and Focus aspect ratio on the site.
    {
      name: 'landingChapters',
      testMatch: /scenarios\/landing\/chapters\.spec\.ts$/,
      use: { viewport: { width: 800, height: 628 }, deviceScaleFactor: 2 },
    },
    // The phone app's own Boards screen, the site's closer crop below 640 px.
    {
      name: 'landingChaptersPhone',
      testMatch: /scenarios\/landing\/chapters-phone\.spec\.ts$/,
      use: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
    // Feature screenshots for the website's pages and blog posts. 1028×768 CSS
    // @2x → 2056×1536, the 4:3 frame those pages use.
    {
      name: 'landingSite',
      testMatch: /scenarios\/landing\/site\.spec\.ts$/,
      use: { viewport: { width: 1028, height: 768 }, deviceScaleFactor: 2 },
    },
    // Pictures for the wiki's First Steps page: a small window, so that the text
    // stays readable at the width of a wiki page.
    {
      name: 'wikiFirstSteps',
      testMatch: /scenarios\/wiki\/first-steps\.spec\.ts$/,
      use: { viewport: { width: 920, height: 620 }, deviceScaleFactor: 2 },
    },
    // Optional website scenes + phone shot (opt-in via SP_SCREENSHOT_LANDING_SCENES=1).
    {
      name: 'landingScenes',
      testMatch: /scenarios\/landing\/scenes\.spec\.ts$/,
      use: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
    },
    {
      name: 'landingCalm',
      testMatch: /scenarios\/landing\/scenes\.spec\.ts$/,
      use: { viewport: { width: 1000, height: 720 }, deviceScaleFactor: 2 },
    },
    {
      name: 'landingPhone',
      testMatch: /scenarios\/landing\/phone\.spec\.ts$/,
      use: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],

  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: process.env.CI
          ? 'npm run serveFrontend:e2e:prod'
          : 'npm run startFrontend:e2e',
        url: 'http://localhost:4242',
        reuseExistingServer: !process.env.CI,
        timeout: 2 * 60 * 1000,
        stdout: 'ignore',
        stderr: 'pipe',
      },

  outputDir: path.join(__dirname, '..', '.tmp', 'screenshots', '_test-results'),

  timeout: 180 * 1000,
  expect: { timeout: 20 * 1000 },
});

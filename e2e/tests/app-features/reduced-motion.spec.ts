import { expect, test } from '../../fixtures/test.fixture';

// Peak number of script-driven (Angular) animations while navigating to the
// planner. CSS transitions are excluded: the OS setting only turns off Angular motion.
// The window is anchored to the page actually rendering, not to the hash change:
// the planner is lazy-loaded and its chunks can take >1s on a cold CI dev server,
// which made a fixed window see nothing (flake in run 47646221547).
// Resolves -1 if the planner never renders, so neither test can pass vacuously.
const sampleRouteAnimations = (): Promise<number> =>
  new Promise((resolve) => {
    const SETTLE_MS = 600;
    const TIMEOUT_MS = 10000;
    let peak = 0;
    let renderedAt: number | undefined;
    const start = performance.now();
    const tick = (): void => {
      const now = performance.now();
      const count = document
        .getAnimations()
        .filter(
          (a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation),
        ).length;
      peak = Math.max(peak, count);
      if (renderedAt === undefined && document.querySelector('planner')) {
        renderedAt = now;
      }
      if (renderedAt !== undefined && now - renderedAt >= SETTLE_MS) {
        resolve(peak);
      } else if (now - start >= TIMEOUT_MS) {
        resolve(-1);
      } else {
        requestAnimationFrame(tick);
      }
    };
    location.hash = '#/planner';
    requestAnimationFrame(tick);
  });

test.describe('OS reduced motion', () => {
  // Control: proves the sampler sees route animations, so the zero below means something.
  test('route change animates by default', async ({ page, workViewPage }) => {
    await workViewPage.waitForTaskList();
    expect(await page.evaluate(sampleRouteAnimations)).toBeGreaterThan(0);
  });

  test('route change runs no Angular animation when the OS asks for reduced motion', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    // Switched after boot: the app must follow a live change of the setting.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await page.evaluate(sampleRouteAnimations)).toBe(0);
  });
});

// #5146: with the IME up, what a typed `@` can become must show inside the area
// that is really visible, together with the title. The global add-task bar sits
// above the IME and grows upwards, and its panel of choices takes the height that
// is left from `dvh` and the `--keyboard-*` variables. The E2E spec of the same
// name (mention-dropdown-offscreen-5146.spec.ts) uses a small window instead; this
// checks what Android actually reports.
//
// `@` (days and times) always has choices, so no data setup is needed.

const INPUT = 'add-task-bar.global .main-input';
const PANEL_HOST = 'add-task-bar.global add-task-bar-panel';
const PANEL = `${PANEL_HOST} .panel`;
/** Rounding slack in CSS px. */
const SLACK = 1;

export default async ({ page, adb, ime, probe, StageError }) => {
  // The emulator reports `pointer: fine` (the host mouse), so the app boots as
  // a hybrid device in mouse mode. A real touch flips InputIntentService to
  // touch, as a user's first tap would; calibrate's tap is real and swallowed.
  await ime.calibrate();

  // Premise: on a real touch device InputIntentService sets this class, which
  // pins the global add-task bar to the bottom — the #5146 layout.
  const isTouchPrimary = await page.evaluate(() =>
    document.body.classList.contains('isTouchPrimary'),
  );
  if (!isTouchPrimary) {
    throw new StageError('premise', 'body.isTouchPrimary is not set on the device');
  }

  // Below 600px the header button is absent and the bottom nav FAB opens the
  // bar instead. Clicked via the DOM: a Playwright click is a CDP mouse event,
  // whose pointermove flips InputIntentService to mouse and drops the premise.
  const addBtn = page.locator('.add-task-button, .tour-addBtn').first();
  await addBtn.waitFor({ state: 'visible', timeout: 20_000 });
  await addBtn.evaluate((el) => el.click());
  await page.locator(INPUT).first().waitFor({ state: 'visible', timeout: 10_000 });

  const tap = await ime.tapAndOpen(INPUT);
  // Typed in one burst, Gboard is still composing the previous word when `@`
  // arrives (README finding 10). A pause after the space lets the composition end.
  await adb.text('test task ');
  await new Promise((r) => setTimeout(r, 800));
  await adb.text('@');

  try {
    await page
      .locator(`${PANEL} .choice`)
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 });
  } catch {
    throw new StageError('choices-not-shown', 'the panel never showed choices');
  }
  // The bar's edge glides to its new height; let it land.
  await page.evaluate(
    (host) =>
      Promise.allSettled(
        document
          .querySelector(host)
          .getAnimations()
          .map(({ finished }) => finished),
      ),
    PANEL_HOST,
  );

  const viewport = await probe(tap.baseline);
  const stillTouchPrimary = await page.evaluate(() =>
    document.body.classList.contains('isTouchPrimary'),
  );
  const geometry = await page.evaluate(
    ({ panel, input }) => {
      const toRect = (r) => ({
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        height: r.height,
      });
      const panelEl = document.querySelector(panel);
      const bar = panelEl.closest('add-task-bar');
      return {
        panelRect: toRect(panelEl.getBoundingClientRect()),
        barRect: toRect(bar.getBoundingClientRect()),
        inputRect: toRect(document.querySelector(input).getBoundingClientRect()),
        panelMaxHeight: getComputedStyle(panelEl).maxHeight,
        choiceRects: [...panelEl.querySelectorAll('.choice')].map((el) =>
          toRect(el.getBoundingClientRect()),
        ),
      };
    },
    { panel: PANEL, input: INPUT },
  );

  const visibleTop = viewport.visualViewportOffsetTop ?? 0;
  const visibleBottom =
    visibleTop + (viewport.visualViewportHeight ?? viewport.innerHeight);
  // A choice counts as visible when it lies within both the visible area and the
  // (scrollable, possibly capped) panel.
  const choicesVisible = geometry.choiceRects.filter(
    (r) =>
      r.top >= Math.max(visibleTop, geometry.panelRect.top) - SLACK &&
      r.bottom <= Math.min(visibleBottom, geometry.panelRect.bottom) + SLACK,
  ).length;

  const checks = {
    stillTouchPrimary,
    imeCoversPage: viewport.path !== 'NO_IME',
    hasChoices: geometry.choiceRects.length > 0,
    titleVisible: geometry.inputRect.top >= visibleTop - SLACK,
    panelBottomVisible: geometry.panelRect.bottom <= visibleBottom + SLACK,
    someChoiceVisible: choicesVisible > 0,
  };

  return {
    pass: Object.values(checks).every(Boolean),
    measurements: {
      path: viewport.path,
      innerHeight: viewport.innerHeight,
      visualViewportHeight: viewport.visualViewportHeight,
      visualViewportOffsetTop: viewport.visualViewportOffsetTop,
      visibleTop,
      visibleBottom,
      panelRect: geometry.panelRect,
      panelMaxHeight: geometry.panelMaxHeight,
      choiceCount: geometry.choiceRects.length,
      choicesVisible,
      barRect: geometry.barRect,
      inputRect: geometry.inputRect,
      checks,
      viewport,
      baseline: tap.baseline,
      tap: { screenPoint: tap.screenPoint, offset: tap.offset, imeShown: tap.imeShown },
    },
  };
};

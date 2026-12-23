import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { addFamily, openInbox, rowOf } from '../../utils/nested-subtask-sync';
import { selectDragTasks, startTaskDrag } from '../../utils/task-multi-drag';

type Frame = { isDragging: boolean; tops: Record<string, number> };

// Samples every frame, so a row that is drawn in a wrong place for even one
// frame after the drop shows up; a final-state assertion can't see that. A
// sample is read in a ResizeObserver callback: those run after every
// requestAnimationFrame callback (where zoneless change detection renders) and
// after layout, right before the frame is painted. A sample read in a
// requestAnimationFrame callback can run before that render and report a jump
// that is never painted.
const recordFrames = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const w = window as unknown as { __dropFrames: Frame[] };
    w.__dropFrames = [];
    const sample = (): void => {
      const tops: Record<string, number> = {};
      document.querySelectorAll('task:not(.cdk-drag-placeholder)').forEach((row) => {
        if (row.closest('.cdk-drag-preview')) return;
        const box = row.getBoundingClientRect();
        const title = row.querySelector('task-title')?.textContent?.trim();
        if (title && box.height) tops[title] = Math.round(box.top);
      });
      const isDragging = !!document.querySelector('.cdk-drag-preview');
      w.__dropFrames.push({ isDragging, tops });
    };
    // Resized every frame, so the observer reports once per frame.
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;top:0;left:0;height:1px;pointer-events:none';
    document.body.append(probe);
    const observer = new ResizeObserver(() => {
      sample();
      if (w.__dropFrames.length >= 90) {
        observer.disconnect();
        probe.remove();
      }
    });
    const resize = (): void => {
      probe.style.width = probe.style.width === '1px' ? '2px' : '1px';
      if (w.__dropFrames.length < 90) requestAnimationFrame(resize);
    };
    resize();
    observer.observe(probe);
  });

/**
 * Drops the row on the top edge of the target. Returns the last frame drawn while
 * dragging, then the frames after the drop.
 */
const dropOnTop = async (
  page: Page,
  source: Locator,
  target: Locator,
): Promise<Frame[]> => {
  await startTaskDrag(page, source.locator('done-toggle').first());
  const box = await target.boundingBox();
  if (!box) throw new Error('Missing drop target');
  const halfWidth = box.width / 2;
  await page.mouse.move(box.x + halfWidth, box.y + 6, { steps: 15 });
  await expect(page.locator('.cdk-drag-placeholder')).toHaveCount(1);
  await recordFrames(page);
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __dropFrames: Frame[] }).__dropFrames.length,
      ),
    )
    .toBe(90);
  const frames = await page.evaluate(
    () => (window as unknown as { __dropFrames: Frame[] }).__dropFrames,
  );
  return frames.slice(frames.map((f) => f.isDragging).lastIndexOf(true));
};

const expectStill = (frames: Frame[]): void => {
  expect(frames.length).toBeGreaterThan(10);
  const last = frames[frames.length - 1].tops;
  frames.forEach((frame) => expect(frame.tops).toEqual(last));
};

/** The other rows stay where the drag showed them, and nothing moves later. */
const expectLandsInPlace = ([shown, ...after]: Frame[], dragged: string): void => {
  expectStill(after);
  const settled = after[after.length - 1].tops;
  for (const [title, top] of Object.entries(shown.tops)) {
    if (!title.includes(dragged))
      expect({ title, top }).toEqual({ title, top: settled[title] });
  }
};

// A drop must show the new order from its first painted frame: no frame with
// the row back in its old place, and no rows sliding back from their drag
// offset.
test.describe('Dropping a task', () => {
  test('draws every row in its new place from the first frame', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await openInbox(client);
    for (const name of ['C', 'B', 'A']) await workView.addTask(`${name}-${p}`);
    await addFamily(client, `R-${p}`, [`V-${p}`, `X-${p}`, `Y-${p}`, `Z-${p}`]);
    // A drop that does nothing is still too: check that B really moves above A.
    const topOf = async (title: string): Promise<number> =>
      (await rowOf(client, title).boundingBox())?.y ?? Number.NaN;
    expect(await topOf(`B-${p}`)).toBeGreaterThan(await topOf(`A-${p}`));

    // Both drops stay off a list's first and last slot: the lines at a list's
    // edges move to the new edge row, so the rows there shift by one line.
    const topLevel = await dropOnTop(
      page,
      rowOf(client, `B-${p}`),
      rowOf(client, `A-${p}`),
    );
    expectLandsInPlace(topLevel, `B-${p}`);
    expect(await topOf(`B-${p}`)).toBeLessThan(await topOf(`A-${p}`));
    const subTasks = await dropOnTop(
      page,
      rowOf(client, `Y-${p}`),
      rowOf(client, `X-${p}`),
    );
    expectLandsInPlace(subTasks, `Y-${p}`);

    await expect(rowOf(client, `R-${p}`).locator('task task-title')).toContainText([
      `V-${p}`,
      `Y-${p}`,
      `X-${p}`,
      `Z-${p}`,
    ]);

    // A group drop moves the whole selection on another path.
    await selectDragTasks(page, [`A-${p}`, `B-${p}`]);
    expect(await topOf(`B-${p}`)).toBeGreaterThan(await topOf(`R-${p}`));
    const group = await dropOnTop(page, rowOf(client, `A-${p}`), rowOf(client, `R-${p}`));
    // The other selected rows show again, so only the frames after the drop count.
    expectStill(group.slice(1));
    expect(await topOf(`B-${p}`)).toBeLessThan(await topOf(`R-${p}`));
  });
});

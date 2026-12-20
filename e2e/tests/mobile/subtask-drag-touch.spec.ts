import { expect, test } from '../../fixtures/test.fixture';
import { addFamily, expectOutline, indent, rowOf } from '../../utils/nested-subtask-sync';
import { touchPan } from '../../utils/touch-pan';

/**
 * Which subtask list takes a drop depends on the pointer position the app tracks
 * itself, so it has to follow a finger as it follows the mouse.
 */
test.describe('Dragging subtasks with a finger', () => {
  // isMobile makes Chromium report `pointer: coarse`, as on Android and iOS. The
  // viewport stays desktop-sized so the shared add-task flow works.
  test.use({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true });

  test('moves a subtask into a group and to another main task', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const id = (name: string): string => `${name}-${testPrefix}`;
    await workViewPage.waitForTaskList();
    await addFamily(client, id('R'), ['M', 'G', 'H', 'X'].map(id));
    await indent(client, id('G'));
    await indent(client, id('H'));
    await addFamily(client, id('Q'), ['S'].map(id));

    const drag = async (
      source: string,
      [target, at]: [string, number],
      expected: string[],
    ): Promise<void> => {
      // The setup used a mouse; a finger on the page switches back to touch.
      await page.evaluate(() =>
        window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })),
      );
      await expect(page.locator('body')).toHaveClass(/isTouchPrimary/);
      const line = rowOf(client, id(source)).locator('.first-line').first();
      const from = await line.boundingBox();
      const to = await rowOf(client, id(target))
        .locator('.first-line')
        .first()
        .boundingBox();
      if (!from || !to) throw new Error('Missing row');
      const halfHeight = from.height / 2;
      const offsetY = to.height * at;
      const start = { x: from.x + 120, y: from.y + halfHeight };
      await touchPan(page, line, 0, {
        start,
        deltaY: to.y + offsetY - start.y,
        steps: 25,
        // Longer than DRAG_DELAY_FOR_TOUCH; before that a move scrolls the page.
        holdMs: 700,
        beforeRelease: () => expect(page.locator('.cdk-drag-preview')).toBeVisible(),
      });
      await expect(page.locator('.cdk-drag-preview, .cdk-drag-placeholder')).toHaveCount(
        0,
      );
      await expectOutline(client, testPrefix, expected);
    };

    await drag('X', ['H', 0.2], ['Q', '  S', 'R', '  M', '    G', '    X', '    H']);
    await drag('X', ['S', 0.2], ['Q', '  X', '  S', 'R', '  M', '    G', '    H']);
  });
});

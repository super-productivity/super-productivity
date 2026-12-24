import { test } from '../../fixtures/test.fixture';
import { addFamily, expectOutline, indent, rowOf } from '../../utils/nested-subtask-sync';

test.describe('Collapse buttons on a phone', () => {
  // The viewport starts desktop-sized so the shared add-task flow works.
  test.use({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true });

  test('a main task and its nested group each react to taps on their own button', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await workView.waitForTaskList();
    await addFamily(client, `R-${p}`, [`M-${p}`, `G-${p}`, `X-${p}`]);
    await indent(client, `G-${p}`);
    await page.setViewportSize({ width: 360, height: 800 });

    // The two sit side by side, so tap each one close to the other.
    const tapButtonOf = async (name: string, at: number): Promise<void> => {
      const button = rowOf(client, `${name}-${p}`)
        .locator('.toggle-sub-tasks-btn')
        .first();
      const box = await button.boundingBox();
      if (!box) throw new Error('Missing collapse button');
      const x = box.width * at;
      const y = box.height / 2;
      await button.tap({ position: { x, y } });
    };
    await tapButtonOf('R', 0.9);
    await expectOutline(client, p, ['R']);
    await tapButtonOf('R', 0.9);
    await expectOutline(client, p, ['R', '  M', '    G', '  X']);
    await tapButtonOf('M', 0.1);
    await expectOutline(client, p, ['R', '  M', '  X']);
  });
});

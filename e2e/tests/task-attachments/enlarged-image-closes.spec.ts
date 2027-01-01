import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';

const disableAnimations = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    (
      window as unknown as {
        __e2eTestHelpers: { store: { dispatch: (action: unknown) => void } };
      }
    ).__e2eTestHelpers.store.dispatch({
      type: '[Global Config] Update Global Config Section',
      sectionKey: 'misc',
      sectionCfg: { isDisableAnimations: true },
      isSkipSnack: true,
      meta: {
        isPersistent: true,
        entityType: 'GLOBAL_CONFIG',
        entityId: 'misc',
        opType: 'UPD',
      },
    });
  });
  await expect(page.locator('body')).toHaveClass(/isDisableAnimations/);
};

const addImageAttachment = async (page: Page, title: string): Promise<void> => {
  const task = page.locator('task').filter({ hasText: title });
  await task.focus();
  await page.keyboard.press('l');
  const dialog = page.locator('dialog-edit-task-attachment');
  await dialog.locator('mat-select[name="type"]').click();
  await page.locator('mat-option').filter({ hasText: 'Image' }).click();
  const pathInput = dialog.locator('input[name="path"]');
  const path = new URL('/assets/icons/icon-128x128.png', page.url()).href;
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await expect(async () => {
    await pathInput.fill(path);
    await expect(pathInput).toHaveValue(path, { timeout: 1000 });
    await expect(save).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
  await save.click();
  await expect(dialog).toHaveCount(0);
  await task.focus();
  await page.keyboard.press('i');
  await expect(page.locator('task-detail-panel task-attachment-list img')).toBeVisible();
};

test('enlarged attachment image closes after zooming in and out with animations disabled', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  await disableAnimations(page);
  await workViewPage.addTask('image-attachment-task');
  await addImageAttachment(page, 'image-attachment-task');

  await page.locator('task-detail-panel task-attachment-list img').click();
  const wrapper = page.locator('.enlarged-image-wrapper');
  await expect(wrapper).toHaveClass(/ani-enter/);
  const enlarged = page.locator('#enlarged-img');

  await enlarged.click();
  await expect(wrapper).toHaveClass(/isZoomed/);
  await enlarged.click();

  await expect(wrapper).toHaveCount(0);
});

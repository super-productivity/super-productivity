import { expect, test } from '../../fixtures/test.fixture';
import {
  createView,
  fillViewEditor,
  openViewEditor,
  saveViewEditor,
  setViewSort,
  viewEditorSection,
} from '../../utils/view-helpers';

test('sorts a view by project and retains the choice after reload', async ({
  page,
  workViewPage,
  projectPage,
  testPrefix,
}) => {
  await workViewPage.waitForTaskList();
  for (const project of ['Project 10', 'project 2']) {
    await projectPage.createProject(project);
    await projectPage.navigateToProjectByName(project);
    await workViewPage.waitForTaskList();
    await workViewPage.addTask(`${project} task A`);
    await workViewPage.addTask(`${project} task B`);
  }
  await createView(page, {
    title: `${testPrefix}-Projects`,
    layout: 'board',
    sections: [{ title: 'All tasks' }],
  });
  const titles = page.locator('boards board-panel planner-task .title');
  await expect(titles).toHaveCount(4);
  const manualOrder = (await titles.allTextContents()).map((title) => title.trim());
  const project2 = manualOrder.filter((title) => title.includes('project 2 task'));
  const project10 = manualOrder.filter((title) => title.includes('Project 10 task'));

  expect(project2).toHaveLength(2);
  expect(project10).toHaveLength(2);

  let dialog = await openViewEditor(page);
  await setViewSort(page, viewEditorSection(dialog, 0), 'Project');
  await saveViewEditor(dialog);
  await expect(titles).toHaveText([...project2, ...project10]);

  await page.reload();
  await expect(titles).toHaveText([...project2, ...project10]);
  dialog = await openViewEditor(page);
  const section = viewEditorSection(dialog, 0);
  const sortButton = section.getByRole('button', { name: /^Sort by: / });
  await expect(sortButton).toContainText('Project');
  await sortButton.click();
  await page.getByRole('menuitemradio', { name: /Descending/ }).click();
  await expect(page.locator('.mat-mdc-menu-panel')).toHaveCount(0);
  await saveViewEditor(dialog);
  await expect(titles).toHaveText([...project10, ...project2]);

  dialog = await openViewEditor(page);
  await fillViewEditor(page, dialog, { layout: 'list' });
  await saveViewEditor(dialog);
  const rows = page.locator('boards board-panel task task-title');
  await expect(rows).toHaveText([...project10, ...project2]);

  dialog = await openViewEditor(page);
  await setViewSort(page, viewEditorSection(dialog, 0), 'Manual');
  await saveViewEditor(dialog);
  await expect(rows).toHaveText(manualOrder);
});

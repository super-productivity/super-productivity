import * as fs from 'fs';
import { expect, test } from '../../fixtures/test.fixture';
import { ImportPage } from '../../pages/import.page';
import { waitForMenuSettled } from '../../utils/waits';

type ProviderState = {
  issueProvider: { entities: Record<string, Record<string, unknown>> };
};

// Data written before OpenProject became a bundled plugin holds the built-in
// provider shape. Loading it must convert the config, so the plugin keeps
// refreshing the already linked work package with the same host and token.
for (const isRestartedAfterImport of [true, false]) {
  test(`a pre-plugin OpenProject provider keeps refreshing its linked work package ${
    isRestartedAfterImport ? 'after a restart' : 'without a restart'
  }`, async ({ page, workViewPage, taskPage }, testInfo) => {
    test.setTimeout(120000);
    await workViewPage.waitForTaskList();

    const backup = JSON.parse(
      fs.readFileSync(ImportPage.getFixturePath('test-backup.json'), 'utf8'),
    );
    const data = backup.data;
    // the built-in OpenProject provider as released clients stored it
    data.issueProvider = {
      ids: ['opLegacy'],
      entities: {
        opLegacy: {
          id: 'opLegacy',
          issueProviderKey: 'OPEN_PROJECT',
          isEnabled: true,
          isAutoPoll: true,
          isAutoAddToBacklog: false,
          isIntegratedAddTaskBar: false,
          defaultProjectId: null,
          pinnedSearch: null,
          host: 'https://openproject.e2e.test',
          projectId: 'legacy-project',
          token: 'synthetic-token',
          filterUsername: null,
          scope: 'assigned-to-me',
          isShowTimeTrackingDialog: false,
          isShowTimeTrackingDialogForEachSubTask: false,
          timeTrackingDialogDefaultTime: 'AllTime',
          isTransitionIssuesEnabled: true,
          isSetProgressOnTaskDone: false,
          progressOnDone: 0,
          availableTransitions: [],
          transitionConfig: {
            IN_PROGRESS: { id: 7, name: 'In progress', _links: {} },
            DONE: 'DO_NOT',
          },
        },
      },
    };
    data.task.ids.push('opLegacyTask');
    data.task.entities['opLegacyTask'] = {
      id: 'opLegacyTask',
      title: '#5 Legacy work package',
      subTaskIds: [],
      timeSpentOnDay: {},
      timeSpent: 0,
      timeEstimate: 0,
      isDone: false,
      notes: '',
      tagIds: [],
      created: 1733000000000,
      attachments: [],
      projectId: 'INBOX_PROJECT',
      issueId: '5',
      issueProviderId: 'opLegacy',
      issueType: 'OPEN_PROJECT',
      issueWasUpdated: false,
      issueLastUpdated: Date.parse('2026-09-01T12:00:00Z'),
      issueAttachmentNr: 0,
    };
    data.project.entities.INBOX_PROJECT.taskIds.push('opLegacyTask');
    const backupPath = testInfo.outputPath('legacy-open-project-backup.json');
    fs.writeFileSync(backupPath, JSON.stringify(backup));

    const authHeaders: string[] = [];
    await page.route('https://openproject.e2e.test/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/v3/work_packages/5') {
        authHeaders.push(route.request().headers()['authorization'] ?? '');
        await route.fulfill({
          json: {
            _type: 'WorkPackage',
            id: 5,
            subject: 'Renamed work package',
            description: { format: 'markdown', raw: '', html: '' },
            createdAt: '2026-09-01T12:00:00Z',
            updatedAt: '2026-09-02T12:00:00Z',
            startDate: null,
            estimatedTime: null,
            storyPoints: null,
            lockVersion: 1,
            _links: {
              self: { href: '/api/v3/work_packages/5', title: 'Renamed work package' },
              status: { href: '/api/v3/statuses/1', title: 'New' },
            },
          },
        });
      } else {
        await route.fulfill({
          json: { _type: 'Collection', total: 0, count: 0, _embedded: { elements: [] } },
        });
      }
    });

    const importPage = new ImportPage(page);
    await importPage.navigateToImportPage();
    await importPage.importBackupFile(backupPath);
    if (isRestartedAfterImport) {
      // the upgrade path: persisted legacy data is migrated and the plugin enabled at startup
      await page.reload();
    }
    // without a restart, loading the data migrates it and enables the plugin at runtime
    // (as after a first sync on a new device)
    await page.goto('/#/project/INBOX_PROJECT/tasks');
    await workViewPage.waitForTaskList();
    // attached after bootstrap via a dynamic import
    await page.waitForFunction(
      () =>
        !!(window as unknown as { __e2eTestHelpers?: { store?: unknown } })
          .__e2eTestHelpers?.store,
    );

    const provider = await page.evaluate(() => {
      let state!: ProviderState;
      (
        window as unknown as {
          __e2eTestHelpers: {
            store: {
              subscribe: (fn: (s: ProviderState) => void) => { unsubscribe: () => void };
            };
          };
        }
      ).__e2eTestHelpers.store
        .subscribe((s) => (state = s))
        .unsubscribe();
      return state.issueProvider.entities['opLegacy'];
    });
    expect(provider['pluginId']).toBe('open-project-issue-provider');
    expect(provider['pluginConfig']).toEqual(
      expect.objectContaining({
        projectId: 'legacy-project',
        host: 'https://openproject.e2e.test',
        token: 'synthetic-token',
        scope: 'assigned-to-me',
        transitionOnStart: '7',
        transitionOnDone: 'DO_NOT',
      }),
    );
    // kept for clients that have not upgraded yet
    expect(provider['host']).toBe('https://openproject.e2e.test');

    const task = taskPage.getTaskByText('#5 Legacy work package');
    await expect(task).toBeVisible();
    const updateItem = page.getByRole('menuitem', { name: 'Update issue data' });
    const openItem = page.getByRole('menuitem', { name: 'Open in browser' });
    // The plugin registers shortly after startup; until then the issue items
    // have no provider icon (Open in browser shows it) and refreshing throws.
    // Reopen the menu until it is there.
    await expect(async () => {
      await page.keyboard.press('Escape');
      await task.click({ button: 'right' });
      await expect(openItem.locator('mat-icon[data-mat-icon-name]')).toBeAttached({
        timeout: 1000,
      });
    }).toPass({ timeout: 20000 });
    await waitForMenuSettled(page);
    await updateItem.click();
    await expect(taskPage.getTaskByText('#5 Renamed work package')).toBeVisible();
    expect(authHeaders.length).toBeGreaterThan(0);
    expect(authHeaders[0]).toBe(
      `Basic ${Buffer.from('apikey:synthetic-token').toString('base64')}`,
    );
  });
}

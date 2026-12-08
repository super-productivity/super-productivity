import * as fs from 'fs';
import type { Route } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { ImportPage } from '../../pages/import.page';

type ProviderState = {
  issueProvider: { entities: Record<string, Record<string, unknown>> };
};

const DAV_ORIGIN = 'https://caldav.e2e.test';
const PRINCIPAL = '/dav/principals/e2e/';
const HOME = '/dav/calendars/e2e/';
const CALENDAR = `${HOME}tasks/`;
const UID = 'legacy-todo-1';
const ETAG = '"legacy-etag-1"';

const escapeXml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const multistatus = (responses: string): string =>
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">' +
  responses +
  '</d:multistatus>';

const okResponse = (href: string, props: string): string =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop>` +
  '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';

const vtodo = (summary: string): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//E2E//EN',
    'BEGIN:VTODO',
    `UID:${UID}`,
    'DTSTAMP:20260901T120000Z',
    `SUMMARY:${summary}`,
    'STATUS:NEEDS-ACTION',
    'END:VTODO',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

// Data written before CalDAV became a bundled plugin holds the built-in
// provider shape. Loading it must convert the config, so the plugin keeps
// refreshing the already linked VTODO with the same server and credentials.
for (const isRestartedAfterImport of [true, false]) {
  test(`a pre-plugin CalDAV provider keeps refreshing its linked VTODO ${
    isRestartedAfterImport ? 'after a restart' : 'without a restart'
  }`, async ({ page, workViewPage, taskPage }, testInfo) => {
    test.setTimeout(120000);
    await workViewPage.waitForTaskList();

    const backup = JSON.parse(
      fs.readFileSync(ImportPage.getFixturePath('test-backup.json'), 'utf8'),
    );
    const data = backup.data;
    // the built-in CalDAV provider as released clients stored it
    data.issueProvider = {
      ids: ['caldavLegacy'],
      entities: {
        caldavLegacy: {
          id: 'caldavLegacy',
          issueProviderKey: 'CALDAV',
          isEnabled: true,
          isAutoPoll: true,
          isAutoAddToBacklog: false,
          isIntegratedAddTaskBar: false,
          defaultProjectId: null,
          pinnedSearch: null,
          caldavUrl: `${DAV_ORIGIN}/dav/`,
          resourceName: 'E2E Tasks',
          username: 'synthetic-user',
          password: 'synthetic-only-not-a-credential',
          categoryFilter: null,
          isAddSubTasks: true,
          pollIntervalMinutes: 30,
          twoWaySync: {
            isDone: 'both',
            title: 'pullOnly',
            notes: 'off',
            deleteOnServer: true,
            createOnServer: false,
          },
        },
      },
    };
    data.task.ids.push('caldavLegacyTask');
    data.task.entities['caldavLegacyTask'] = {
      id: 'caldavLegacyTask',
      title: 'Legacy todo',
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
      issueId: UID,
      issueProviderId: 'caldavLegacy',
      issueType: 'CALDAV',
      issueWasUpdated: false,
      // the built-in provider's hash of an older ETag
      issueLastUpdated: 123456,
      issueAttachmentNr: 0,
      issueLastSyncedValues: { completed: false, summary: 'Legacy todo' },
    };
    data.project.entities.INBOX_PROJECT.taskIds.push('caldavLegacyTask');
    const backupPath = testInfo.outputPath('legacy-caldav-backup.json');
    fs.writeFileSync(backupPath, JSON.stringify(backup));

    const authHeaders: string[] = [];
    await page.route(`${DAV_ORIGIN}/**`, async (route: Route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      authHeaders.push(req.headers()['authorization'] ?? '');
      const xml = (body: string): Promise<void> =>
        route.fulfill({
          status: 207,
          contentType: 'application/xml; charset=utf-8',
          body,
        });
      if (req.method() === 'PROPFIND' && path === '/dav/') {
        return xml(
          multistatus(
            okResponse(
              path,
              `<d:current-user-principal><d:href>${PRINCIPAL}</d:href></d:current-user-principal>`,
            ),
          ),
        );
      }
      if (req.method() === 'PROPFIND' && path === PRINCIPAL) {
        return xml(
          multistatus(
            okResponse(
              path,
              `<cal:calendar-home-set><d:href>${HOME}</d:href></cal:calendar-home-set>`,
            ),
          ),
        );
      }
      if (req.method() === 'PROPFIND' && path === HOME) {
        return xml(
          multistatus(
            okResponse(HOME, '<d:resourcetype><d:collection/></d:resourcetype>') +
              okResponse(
                CALENDAR,
                '<d:displayname>E2E Tasks</d:displayname>' +
                  '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>',
              ),
          ),
        );
      }
      if (req.method() === 'REPORT' && path === CALENDAR) {
        return xml(
          multistatus(
            okResponse(
              `${CALENDAR}${UID}.ics`,
              `<d:getetag>${escapeXml(ETAG)}</d:getetag>` +
                `<cal:calendar-data>${escapeXml(vtodo('Renamed todo'))}</cal:calendar-data>`,
            ),
          ),
        );
      }
      return route.fulfill({ status: 404, body: '' });
    });

    // The plugin is enabled once a provider of its key exists; its code loads
    // after that, and again after a reload.
    const waitForRegistration = (): Promise<unknown> =>
      page.waitForEvent('console', {
        predicate: (msg) =>
          msg
            .text()
            .includes("caldav-issue-provider registered issue provider under 'CALDAV'"),
        timeout: 60000,
      });
    let isRegistered = waitForRegistration();
    const importPage = new ImportPage(page);
    await importPage.navigateToImportPage();
    await importPage.importBackupFile(backupPath);
    if (isRestartedAfterImport) {
      // the upgrade path: persisted legacy data is migrated and the plugin enabled at startup
      await isRegistered;
      isRegistered = waitForRegistration();
      await page.reload();
    }
    // without a restart, loading the data migrates it and enables the plugin at runtime
    // (as after a first sync on a new device)
    await page.goto('/#/project/INBOX_PROJECT/tasks');
    await workViewPage.waitForTaskList();
    await isRegistered;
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
      return state.issueProvider.entities['caldavLegacy'];
    });
    expect(provider['pluginId']).toBe('caldav-issue-provider');
    expect(provider['pluginConfig']).toEqual(
      expect.objectContaining({
        resourceName: 'E2E Tasks',
        caldavUrl: `${DAV_ORIGIN}/dav/`,
        username: 'synthetic-user',
        password: 'synthetic-only-not-a-credential',
        isAddSubTasks: true,
        pollIntervalMinutes: 30,
        isDeleteOnServer: true,
        isAutoCreateIssues: false,
        twoWaySync: { isDone: 'both', title: 'pullOnly', notes: 'off' },
      }),
    );
    // kept for clients that have not upgraded yet
    expect(provider['caldavUrl']).toBe(`${DAV_ORIGIN}/dav/`);

    const task = taskPage.getTaskByText('Legacy todo');
    await expect(task).toBeVisible();
    await task.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Update issue data' }).click();
    await expect(taskPage.getTaskByText('Renamed todo')).toBeVisible();
    expect(authHeaders.length).toBeGreaterThan(0);
    expect(authHeaders[0]).toBe(
      `Basic ${Buffer.from('synthetic-user:synthetic-only-not-a-credential').toString('base64')}`,
    );
  });
}

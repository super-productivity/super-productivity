import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { IssueHeaderComponent } from './issue-header.component';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { DEFAULT_TASK, TaskWithSubTasks } from '../../tasks/task.model';

describe('IssueHeaderComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [IssueHeaderComponent],
      providers: [provideTranslateService()],
    });
  });

  it('previews the description, then the last comment only for an update', () => {
    const fixture = TestBed.createComponent(IssueHeaderComponent);
    const task = { ...DEFAULT_TASK, issueType: 'GITHUB', issueId: '42' };
    fixture.componentRef.setInput('task', task);
    fixture.componentRef.setInput('issue', {
      url: 'https://github.com/acme/desk-app/issues/42',
      state: 'open',
      assignee: 'jonas',
      body: 'Sync after wake',
      comments: [
        { author: 'alex', body: 'Earlier' },
        { author: 'mira', body: 'New comment' },
      ],
    });
    const component = fixture.componentInstance;
    expect(component.summary()).toEqual({
      provider: 'acme/desk-app',
      metadata: 'open · jonas',
      count: 2,
      preview: 'Sync after wake',
    });
    fixture.componentRef.setInput('task', { ...task, issueWasUpdated: true });
    expect(component.summary().preview).toBe('mira · New comment');
  });

  it('reads nested Jira fields and falls back to the description without comments', () => {
    const fixture = TestBed.createComponent(IssueHeaderComponent);
    fixture.componentRef.setInput('task', {
      ...DEFAULT_TASK,
      issueType: 'JIRA',
      issueWasUpdated: true,
    });
    fixture.componentRef.setInput('issue', {
      status: { name: 'In progress' },
      assignee: { displayName: 'Jonas Park' },
      description: 'Reproduce on Windows',
      comments: [],
    });
    expect(fixture.componentInstance.summary()).toEqual({
      provider: 'Jira',
      metadata: 'In progress · Jonas Park',
      count: 0,
      preview: 'Reproduce on Windows',
    });
  });

  it('uses the CalDAV note and status label in the preview', () => {
    const fixture = TestBed.createComponent(IssueHeaderComponent);
    fixture.componentRef.setInput('task', { ...DEFAULT_TASK, issueType: 'CALDAV' });
    fixture.componentRef.setInput('issue', {
      note: 'Pick up the package',
      statusLabel: 'In progress',
    });
    const summary = fixture.componentInstance.summary();
    expect(summary.metadata).toBe('In progress');
    expect(summary.preview).toBe('Pick up the package');
  });

  it('updates metadata when a plugin registers and unregisters with an unchanged task', () => {
    const registry = TestBed.inject(PluginIssueProviderRegistryService);
    const fixture = TestBed.createComponent(IssueHeaderComponent);
    const component = fixture.componentInstance;
    const task: TaskWithSubTasks = {
      ...DEFAULT_TASK,
      id: 'task-1',
      projectId: 'project-1',
      subTasks: [],
      issueType: 'GITHUB',
      issueId: '1',
      issueProviderId: 'provider-1',
    };
    fixture.componentRef.setInput('task', task);

    expect(component.icon()).toBeUndefined();
    expect(component.providerName()).toBeUndefined();

    registry.register({
      pluginId: 'github-issue-provider',
      issueProviderKey: 'GITHUB',
      name: 'GitHub Issues',
      humanReadableName: 'GitHub',
      icon: 'plugin-github-issue-provider-icon',
      pollIntervalMs: 60000,
      issueStrings: { singular: 'Issue', plural: 'Issues' },
      definition: {
        configFields: [],
        issueDisplay: [],
        getHeaders: () => ({}),
        searchIssues: async () => [],
        getById: async () => ({ id: '1', title: 'Issue', body: '', url: '' }),
        getIssueLink: () => 'https://github.com/example/repo/issues/1',
      },
    });

    expect(component.icon()).toBe('plugin-github-issue-provider-icon');
    expect(component.providerName()).toBe('GitHub Issues');

    registry.unregister('github-issue-provider');

    expect(component.icon()).toBeUndefined();
    expect(component.providerName()).toBeUndefined();
    expect(component.task()).toBe(task);
  });
});

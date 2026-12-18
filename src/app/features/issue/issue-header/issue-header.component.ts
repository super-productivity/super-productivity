import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { TaskWithSubTasks } from '../../tasks/task.model';
import {
  GITHUB_TYPE,
  ISSUE_PROVIDER_HUMANIZED,
  ISSUE_PROVIDER_ICON_MAP,
  JIRA_TYPE,
} from '../issue.const';
import { BuiltInIssueProviderKey, IssueData, IssueProviderKey } from '../issue.model';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { truncate } from '../../../util/truncate';
import { getByPath } from '../issue-content/get-by-path.util';
import { JIRA_ISSUE_CONTENT_CONFIG } from '../providers/jira/jira-issue-content.const';
import { toPreviewText } from './to-preview-text';

@Component({
  selector: 'issue-header',
  templateUrl: './issue-header.component.html',
  styleUrls: ['./issue-header.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, TranslatePipe],
})
export class IssueHeaderComponent {
  private _pluginRegistry = inject(PluginIssueProviderRegistryService);

  task = input.required<TaskWithSubTasks>();

  readonly issue = input<IssueData | null>(null);
  readonly issueKey = input('');
  readonly expanded = input(false);
  readonly T = T;

  readonly summary = computed(() => {
    this._pluginRegistry.registrationVersion();
    const issue = this.issue();
    const { issueType, issueWasUpdated } = this.task();
    const jira = issueType === JIRA_TYPE;
    const text = (value: unknown): string =>
      typeof value === 'string' ? value.trim() : '';
    const field = (path: string): string => text(getByPath(issue, path));
    const repo =
      issueType === GITHUB_TYPE
        ? field('url').match(/\/([^/]+\/[^/]+)\/(?:issues|pull)\/\d+/)?.[1]
        : undefined;
    const provider = repo || this.providerName() || issueType;
    // ClickUp, CalDAV and Trello expose display labels separately from machine state.
    const status = jira
      ? field('status.name')
      : field('statusName') || field('statusLabel') || field('state') || field('status');
    const assignee = field(jira ? 'assignee.displayName' : 'assignee');
    const comments = getByPath(issue, 'comments');
    const count = Array.isArray(comments) ? comments.length : 0;
    let preview = jira ? field('description') : field('body') || field('note');
    if (issueWasUpdated && issueType && Array.isArray(comments) && count) {
      const cfg = jira
        ? JIRA_ISSUE_CONTENT_CONFIG.comments
        : this._pluginRegistry.getCommentsConfig(issueType);
      const last = comments[count - 1];
      const body = text(getByPath(last, cfg?.bodyField ?? 'body'));
      const author = text(getByPath(last, cfg?.authorField ?? 'author'));
      if (body) preview = [author, body].filter(Boolean).join(' · ');
    }
    return {
      provider,
      metadata: [status, assignee].filter(Boolean).join(' · '),
      count,
      // The header's accessible name includes the preview even beyond the CSS line clamp.
      preview: truncate(toPreviewText(preview), 180),
    };
  });

  icon = computed(() => {
    this._pluginRegistry.registrationVersion();
    const key = this.task().issueType as IssueProviderKey;
    if (!key) return '';
    if (this._pluginRegistry.hasProvider(key)) {
      return this._pluginRegistry.getSvgIcon(key);
    }
    return ISSUE_PROVIDER_ICON_MAP[key as BuiltInIssueProviderKey];
  });

  providerName = computed(() => {
    this._pluginRegistry.registrationVersion();
    const key = this.task().issueType as IssueProviderKey;
    if (!key) return '';
    if (this._pluginRegistry.hasProvider(key)) {
      return this._pluginRegistry.getName(key);
    }
    return ISSUE_PROVIDER_HUMANIZED[key as BuiltInIssueProviderKey];
  });
}

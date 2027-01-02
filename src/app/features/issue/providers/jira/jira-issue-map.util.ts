import {
  JiraAttachment,
  JiraAuthor,
  JiraChangelogEntry,
  JiraComment,
  JiraIssue,
  JiraIssueReduced,
  JiraRelatedIssue,
  JiraSubtask,
} from './jira-issue.model';
import {
  JiraApiEnvelope,
  JiraIssueOriginal,
  JiraIssueOriginalSubtask,
  JiraIssuesEnvelope,
  JiraIssueEnvelope,
  JiraOriginalAttachment,
  JiraOriginalAuthor,
  JiraOriginalChangelog,
  JiraOriginalComment,
  JiraOriginalIssueLink,
  JiraOriginalLinkedIssue,
  JiraPickerSearchEnvelope,
  JiraJQLSearchEnvelope,
  JiraTransitionsEnvelope,
} from './jira-api-responses';
import { JiraCfg } from './jira.model';
import {
  DropPasteIcons,
  DropPasteInputType,
} from '../../../../core/drop-paste-input/drop-paste.model';
import { IssueProviderKey, SearchResultItem } from '../../issue.model';
import { TaskAttachment } from '../../../tasks/task-attachment/task-attachment.model';
import { dedupeByKey } from '../../../../util/de-dupe-by-key';
import { JIRA_TYPE } from '../../issue.const';
import { IssueLog } from '../../../../core/log';

export const mapToSearchResults = (res: JiraPickerSearchEnvelope): SearchResultItem[] => {
  const sourceIssues = res.response.sections.map((sec) => sec.issues).flat();
  const uniqueIssues = dedupeByKey(sourceIssues, 'key');
  IssueLog.log('Jira picker search response', {
    sectionCount: res.response.sections.length,
    issueCount: sourceIssues.length,
    uniqueIssueCount: uniqueIssues.length,
  });

  const issues = uniqueIssues.map((issue) => {
    return {
      title: issue.key + ' ' + issue.summaryText,
      titleHighlighted: issue.key + ' ' + issue.summary,
      issueType: JIRA_TYPE as IssueProviderKey,
      // NOTE: JiraPickerIssue is intentionally partial vs JiraIssueReduced;
      // full issue data is fetched when the user selects a search result
      issueData: {
        ...issue,
        summary: issue.summaryText,
        // NOTE: we always use the key, because it allows us to create the right link
        id: issue.key,
      } as unknown as JiraIssueReduced,
    };
  });
  return issues;
};

export const mapToSearchResultsForJQL = (
  res: JiraJQLSearchEnvelope,
): SearchResultItem[] => {
  const uniqueIssues = dedupeByKey(res.response.issues, 'key');
  IssueLog.log('Jira JQL search response', {
    issueCount: res.response.issues.length,
    uniqueIssueCount: uniqueIssues.length,
  });

  const issues = uniqueIssues.map((issue) => {
    const summary = issue.fields.summary;
    return {
      title: issue.key + ' ' + summary,
      titleHighlighted: issue.key + ' ' + summary,
      issueType: JIRA_TYPE as IssueProviderKey,
      issueData: {
        ...issue,
        summary,
        // NOTE: we always use the key, because it allows us to create the right link
        id: issue.key,
      } as unknown as JiraIssueReduced,
    };
  });
  return issues;
};

export const mapIssuesResponse = (res: JiraIssuesEnvelope, cfg: JiraCfg): JiraIssue[] => {
  return res.response.issues.map((issue) => {
    return mapIssue(issue, cfg);
  });
};

export const mapResponse = (res: JiraApiEnvelope): unknown => res.response;

export const mapIssueResponse = (res: JiraIssueEnvelope, cfg: JiraCfg): JiraIssue =>
  mapIssue(res.response, cfg);

// Number fields return a number, text fields a string, select lists `{ value }`
const parseStoryPoints = (value: unknown): number | undefined => {
  const raw =
    value !== null && typeof value === 'object'
      ? (value as { value?: unknown }).value
      : value;
  const points = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return typeof points === 'number' && Number.isFinite(points) ? points : undefined;
};

export const mapIssue = (issue: JiraIssueOriginal, cfg: JiraCfg): JiraIssue => {
  const issueCopy = Object.assign({}, issue);
  const fields = issueCopy.fields;
  const storyPoints = cfg.storyPointFieldId
    ? parseStoryPoints((fields as Record<string, unknown>)[cfg.storyPointFieldId])
    : undefined;
  IssueLog.log('Jira issue fields mapped', {
    issueKey: issueCopy.key,
    componentCount: fields.components?.length ?? 0,
    attachmentCount: fields.attachment?.length ?? 0,
    commentCount: fields.comment?.comments?.length ?? 0,
    subtaskCount: fields.subtasks?.length ?? 0,
    issueLinkCount: fields.issuelinks?.length ?? 0,
    hasDescription: !!fields.description,
    hasAssignee: !!fields.assignee,
    hasStoryPoints: storyPoints !== undefined,
  });

  return {
    key: issueCopy.key,
    // NOTE: we always use the key, because it allows us to create the right link
    id: issueCopy.key,
    components: fields.components,
    timeestimate: fields.timeestimate,
    timespent: fields.timespent,
    description: fields.description,
    summary: fields.summary,
    updated: fields.updated,
    status: fields.status,
    priority: fields.priority,
    storyPoints,
    attachments: fields.attachment && fields.attachment.map(mapAttachment),
    comments:
      !!fields.comment && !!fields.comment.comments
        ? fields.comment.comments.map(mapComments)
        : [],
    changelog: mapChangelog(issueCopy.changelog as JiraOriginalChangelog),
    assignee: mapAuthor(fields.assignee, true),
    subtasks: fields.subtasks?.length ? mapSubTasks(fields.subtasks) : [],
    relatedIssues: fields.issuelinks?.length ? mapIssueLinks(fields.issuelinks) : [],
    // url: makeIssueUrl(cfg.host, issueCopy.key)
  };
};

const mapIssueLinks = (issueLinks: JiraOriginalIssueLink[]): JiraRelatedIssue[] => {
  IssueLog.log('Jira issue links mapped', {
    issueLinkCount: issueLinks.length,
    inwardIssueCount: issueLinks.filter((il) => !!il.inwardIssue).length,
    outwardIssueCount: issueLinks.filter((il) => !!il.outwardIssue).length,
  });

  return issueLinks.map((il) => {
    const isInwardIssue = !!il.inwardIssue;
    const relatedIssue = (il.inwardIssue || il.outwardIssue) as JiraOriginalLinkedIssue;
    return {
      id: relatedIssue.id as string,
      key: relatedIssue.key as string,
      relatedHow: isInwardIssue ? il.type.inward : il.type.outward,
      summary: relatedIssue.fields.summary,
    };
  });
};

const mapSubTasks = (subtasks: JiraIssueOriginalSubtask[]): JiraSubtask[] => {
  return subtasks.map((st) => ({
    id: st.id,
    key: st.key,
    summary: st.fields.summary,
  }));
};

export const mapAuthor = (
  author: JiraOriginalAuthor,
  isOptional: boolean = false,
): JiraAuthor | null => {
  if (!author) {
    return null;
  }
  return Object.assign({}, author, {
    self: undefined,
    avatarUrls: undefined,
    avatarUrl: author.avatarUrls['48x48'],
  });
};
export const mapAttachment = (attachment: JiraOriginalAttachment): JiraAttachment => {
  return Object.assign({}, attachment, {
    self: undefined,
    author: undefined,
  });
};
export const mapComments = (comment: JiraOriginalComment): JiraComment => {
  return Object.assign({}, comment, {
    self: undefined,
    updateAuthor: undefined,
    author: mapAuthor(comment.author),
  });
};

export const mapJiraAttachmentToAttachment = (
  jiraAttachment: JiraAttachment,
): TaskAttachment => {
  const type = mapAttachmentType(jiraAttachment.mimeType);
  return {
    id: null,
    title: jiraAttachment.filename,
    path: jiraAttachment.thumbnail || jiraAttachment.content,
    originalImgPath: jiraAttachment.content,
    type,
    icon: DropPasteIcons[type],
  };
};

export const mapChangelog = (changelog: JiraOriginalChangelog): JiraChangelogEntry[] => {
  const newChangelog: JiraChangelogEntry[] = [];
  if (!changelog) {
    return [];
  }

  changelog.histories.forEach((entry) => {
    entry.items.forEach((item) => {
      newChangelog.push({
        author: mapAuthor(entry.author, true),
        created: entry.created,
        field: item.field,
        from: item.fromString,
        to: item.toString,
      });
    });
  });
  return newChangelog;
};

export const mapTransitionResponse = (res: JiraTransitionsEnvelope): unknown =>
  res.response.transitions;

const mapAttachmentType = (mimeType: string): DropPasteInputType => {
  switch (mimeType) {
    case 'image/gif':
    case 'image/jpeg':
    case 'image/png':
      return 'IMG';

    default:
      return 'LINK';
  }
};

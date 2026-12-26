import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';
import { IssueProviderKey } from '../issue/issue.model';
import { RecentlyDeletedEntry } from '../tasks/recently-deleted/recently-deleted.util';
import { TaskRepeatCfg } from '../task-repeat-cfg/task-repeat-cfg.model';

/** One thing global search can find: a task, a note, a project or a tag. */
export interface SearchItem {
  id: string;
  title: string;
  /** The title, normalized for matching (`normalizeSearchText`). */
  normTitle: string;
  /**
   * Everything else that matches, normalized: notes, link-attachment URLs and,
   * for a deleted task, its subtasks' titles (a match on one finds the parent).
   */
  normBody: string;
  /** The notes or note content as written, for the snippet. */
  body: string;

  // for the navigation
  projectId: string | null;
  parentId: string | null;
  /** Parent task title when this is a sub-task (for breadcrumb display) */
  parentTitle: string | null;
  tagId: string;
  /** Tags that put the item in a tag scope: its own and its parent's. */
  scopeTagIds: readonly string[];
  isArchiveTask: boolean;
  isDone: boolean;

  /** Among equally good matches the newest comes first: last change, or when done. */
  sortTime: number;
  dueDay: string | null;
  dueWithTime: number | null;
  doneOn: number | null;

  // for the icons
  issueType: IssueProviderKey | null;
  /** Where the item lives: its project, else its tag (for a note: Today). */
  ctx: Tag | Project;
  /** `Folder › Project`: the breadcrumb, before a parent task's title. */
  contextPath: string;
  /** The context's colour, for the breadcrumb dot. */
  color: string;
  isNote?: boolean;
  /** A project itself as a result; selecting it opens that project (#10223). */
  isProject?: boolean;
  /** A tag itself as a result; selecting it opens that tag (#10223). */
  isTag?: boolean;
  /** A task in Recently deleted; selecting it restores it (#2778). */
  deletedEntry?: RecentlyDeletedEntry;
  /**
   * A recurring task between two copies; selecting it opens its settings.
   * `dueDay` is the day of its next copy.
   */
  repeatCfg?: TaskRepeatCfg;
  /** Its rule in words, e.g. "Weekly on Wed". */
  repeatRule?: string;
}

/** Narrows a search to one project's or one tag's items. */
export interface SearchScope {
  type: 'PROJECT' | 'TAG';
  id: string;
  title: string;
  color: string;
}

export interface SearchQueryParams {
  focusItem: string;
  dateStr?: string;
  isInBacklog?: boolean;
  /**
   * Set only when the navigation started from global search, i.e. when the user
   * asked "where is this?". The reveal paths draw their attention highlight off
   * this, never off `focusItem` alone — every other caller of
   * `NavigateToTaskService.navigate()` (reminder snacks, tracked-task pill,
   * issue creation, calendar banner) sets `focusItem` without anyone having
   * asked for attention. (#5476)
   */
  isFromSearch?: boolean;
}

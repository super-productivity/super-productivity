// TODO correct type
import { BaseIssueProviderCfg } from '../../issue.model';
import { CalendarIntegrationEvent } from '../../../calendar-integration/calendar-integration.model';

export interface CalendarProviderCfg extends BaseIssueProviderCfg {
  icalUrl: string;
  name?: string;
  isAutoImportForCurrentDay: boolean;
  isReferenceCalendar?: boolean;
  color?: string;
  icon?: string;
  checkUpdatesEvery: number;
  showBannerBeforeThreshold: number | null | undefined;
  isDisabledForWebApp?: boolean;
  /**
   * Import the event start as the task deadline (deadlineDay/deadlineWithTime)
   * instead of the planned date (dueDay/dueWithTime). Optional: when missing,
   * imports behave as they do today (#10719).
   */
  isImportEventStartAsDeadline?: boolean;
  filterIncludeRegex?: string | null;
  filterExcludeRegex?: string | null;
}

export type LegacyCalendarProvider = Readonly<{
  isEnabled: boolean;
  id: string;
  icalUrl: string;
  defaultProjectId: string | null;
  checkUpdatesEvery: number;
  showBannerBeforeThreshold: null | number;
}>;

export type CalendarContextInfoTarget = 'GOOGLE' | 'OUTLOOK365' | 'OTHER';

export interface ICalIssue extends CalendarIntegrationEvent {
  id: string;
}

export type ICalIssueReduced = ICalIssue;

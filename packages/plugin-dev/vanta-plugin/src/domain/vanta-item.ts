export type UnknownRecord = Record<string, unknown>;

export type VantaItemKind = 'test';

export type VantaSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info' | 'unknown';

export interface VantaManagerItem {
  externalId: string;
  kind: VantaItemKind;
  title: string;
  description?: string;
  status: string;
  severity: VantaSeverity;
  dueAt?: string;
  externalUrl: string;
  owner?: string;
  testMode: string;
  failingEntityCount: number;
  failingEntityLabel: string;
  isOpen: boolean;
}

export interface VantaTest extends UnknownRecord {
  id?: string;
  name?: string;
  status?: string;
  description?: string;
  remediationDate?: string | null;
  failingItemCount?: number;
  url?: string;
}

const severityWeight: Record<VantaSeverity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
  unknown: 0,
};

export const compareVantaItems = (a: VantaManagerItem, b: VantaManagerItem): number => {
  const aDue = toTime(a.dueAt);
  const bDue = toTime(b.dueAt);

  if (aDue !== bDue) {
    return aDue - bDue;
  }

  const severityDiff = severityWeight[b.severity] - severityWeight[a.severity];
  if (severityDiff !== 0) {
    return severityDiff;
  }

  return a.title.localeCompare(b.title);
};

const toTime = (dateValue: string | undefined): number => {
  if (!dateValue) {
    return Number.MAX_SAFE_INTEGER;
  }

  const parsed = new Date(dateValue).getTime();
  return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
};

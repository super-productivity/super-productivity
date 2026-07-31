import type {
  UnknownRecord,
  VantaManagerItem,
  VantaSeverity,
  VantaTest,
} from '../domain/vanta-item';

export const mapVantaTest = (test: VantaTest): VantaManagerItem | null => {
  const externalId = firstString(test, ['id', 'testId', 'uid', 'test.id']);
  if (!externalId) {
    return null;
  }

  const status = firstString(test, [
    'status',
    'remediationStatus',
    'testStatus',
    'latestStatus',
    'result.status',
  ]);
  const normalizedStatus = (status ?? 'UNKNOWN').toUpperCase();
  const externalUrl =
    firstString(test, ['url', 'appUrl', 'testUrl', 'dashboardUrl']) ??
    `https://app.vanta.com/tests/${encodeURIComponent(externalId)}`;
  const failingEntityCount = extractFailingEntityCount(test);

  return {
    externalId,
    kind: 'test',
    title:
      firstString(test, ['name', 'testName', 'title', 'displayName', 'test.name']) ?? externalId,
    description: firstString(test, ['description', 'details', 'summary']) ?? undefined,
    status: normalizedStatus,
    severity: mapTestSeverity(test, normalizedStatus),
    dueAt: soonestDate(collectCandidateDates(test)) ?? undefined,
    externalUrl,
    owner: extractOwner(test) ?? undefined,
    testMode: extractTestMode(test),
    failingEntityCount,
    failingEntityLabel: extractFailingEntityLabel(test, failingEntityCount),
    isOpen: isOpenTest(normalizedStatus),
  };
};

const mapTestSeverity = (test: UnknownRecord, status: string): VantaSeverity => {
  const explicit = normalizeSeverity(firstString(test, ['severity', 'priority']));
  if (explicit !== 'unknown') {
    return explicit;
  }

  const failingEntityCount = extractFailingEntityCount(test);

  if (status.includes('OVERDUE') || failingEntityCount >= 10) {
    return 'high';
  }

  if (isOpenTest(status)) {
    return 'medium';
  }

  return 'info';
};

const normalizeSeverity = (value: string | null): VantaSeverity => {
  switch (value?.trim().toLowerCase()) {
    case 'critical':
      return 'critical';
    case 'high':
      return 'high';
    case 'medium':
    case 'moderate':
      return 'medium';
    case 'low':
      return 'low';
    case 'info':
    case 'informational':
      return 'info';
    default:
      return 'unknown';
  }
};

const isOpenTest = (status: string): boolean =>
  ![
    'OK',
    'PASS',
    'PASSED',
    'PASSING',
    'COMPLIANT',
    'COMPLETE',
    'COMPLETED',
    'FIXED',
    'RESOLVED',
  ].includes(status.toUpperCase());

const extractOwner = (raw: UnknownRecord): string | null => {
  const owner = firstPresent(raw, ['owner', 'assignee', 'responsibleUser', 'remediationOwner']);
  if (typeof owner === 'string' && owner.trim()) {
    return owner.trim();
  }

  if (isRecord(owner)) {
    return firstString(owner, ['email', 'emailAddress', 'name', 'displayName', 'fullName', 'id']);
  }

  return firstString(raw, [
    'ownerEmail',
    'ownerEmailAddress',
    'ownerName',
    'assigneeEmail',
    'assigneeName',
  ]);
};

const extractTestMode = (raw: UnknownRecord): string =>
  firstString(raw, [
    'testType',
    'type',
    'mode',
    'automationType',
    'checkType',
    'source',
    'result.type',
  ]) ?? 'Automated';

const extractFailingEntityCount = (raw: UnknownRecord): number => {
  const explicit = firstNumber(raw, [
    'failingEntityCount',
    'failingEntitiesCount',
    'failingItemCount',
    'failingItemsCount',
    'failedItemCount',
    'failedItemsCount',
    'failureCount',
    'itemsFailingCount',
    'count',
    'result.failingEntityCount',
    'result.failingItemCount',
    'remediationStatusInfo.itemCount',
  ]);

  if (explicit !== null) {
    return explicit;
  }

  for (const path of [
    'failingEntities',
    'failingItems',
    'failedItems',
    'failures',
    'failingResources',
    'result.failingEntities',
    'result.failingItems',
  ]) {
    const value = getPath(raw, path);
    if (Array.isArray(value)) {
      return value.length;
    }
  }

  return 0;
};

const extractFailingEntityLabel = (raw: UnknownRecord, count: number): string => {
  const explicit = firstString(raw, [
    'failingEntityLabel',
    'failingEntityTypePlural',
    'failingEntitiesType',
    'failingEntityType',
    'failingItemTypePlural',
    'failingItemType',
    'resourceTypePlural',
    'resourceType',
    'assetType',
    'entityType',
    'itemType',
    'remediationStatusInfo.itemType',
  ]);

  if (explicit) {
    return normalizeEntityLabel(explicit, count);
  }

  const sample = firstRecordFromPaths(raw, [
    'failingEntities',
    'failingItems',
    'failedItems',
    'failingResources',
    'result.failingEntities',
    'result.failingItems',
  ]);
  const sampleLabel = sample
    ? firstString(sample, [
        'resourceType',
        'assetType',
        'entityType',
        'itemType',
        'type',
        'service',
        'kind',
      ])
    : null;

  return normalizeEntityLabel(sampleLabel ?? 'failing entity', count);
};

const normalizeEntityLabel = (label: string, count: number): string => {
  const trimmed = label.trim();
  if (!trimmed) {
    return count === 1 ? 'failing entity' : 'failing entities';
  }

  return count === 1 || trimmed.endsWith('s') ? trimmed : `${trimmed}s`;
};

const collectCandidateDates = (
  value: unknown,
  path: string[] = [],
  dates: string[] = [],
): string[] => {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectCandidateDates(item, [...path, String(index)], dates));
    return dates;
  }

  if (!isRecord(value)) {
    return dates;
  }

  for (const [key, child] of Object.entries(value)) {
    const lowerKey = key.toLowerCase();
    const lowerPath = [...path, key].join('.').toLowerCase();
    const looksLikeDeadline =
      lowerKey.includes('deadline') ||
      lowerKey === 'due' ||
      lowerKey === 'duedate' ||
      lowerKey === 'due_at' ||
      lowerKey === 'dueat' ||
      (lowerPath.includes('remediation') &&
        (lowerKey.includes('date') || lowerKey.includes('due')));

    if (looksLikeDeadline) {
      const date = toDateOnly(child);
      if (date) {
        dates.push(date);
      }
    }

    if (Array.isArray(child) || isRecord(child)) {
      collectCandidateDates(child, [...path, key], dates);
    }
  }

  return dates;
};

const soonestDate = (dates: string[]): string | null => {
  const uniqueDates = [...new Set(dates)].sort();
  return uniqueDates[0] ?? null;
};

const toDateOnly = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const direct = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (direct) {
      return direct[1];
    }

    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    const milliseconds = value > 10_000_000_000 ? value : value * 1000;
    const parsed = new Date(milliseconds);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
  }

  return null;
};

const firstString = (record: UnknownRecord, paths: string[]): string | null => {
  for (const path of paths) {
    const value = getPath(record, path);
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }

  return null;
};

const firstNumber = (record: UnknownRecord, paths: string[]): number | null => {
  for (const path of paths) {
    const value = getPath(record, path);
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }

  return null;
};

const firstPresent = (record: UnknownRecord, paths: string[]): unknown => {
  for (const path of paths) {
    const value = getPath(record, path);
    if (value !== undefined && value !== null) {
      return value;
    }
  }

  return undefined;
};

const firstRecordFromPaths = (record: UnknownRecord, paths: string[]): UnknownRecord | null => {
  for (const path of paths) {
    const value = getPath(record, path);
    if (Array.isArray(value)) {
      const firstRecord = value.find(isRecord);
      if (firstRecord) {
        return firstRecord;
      }
    }
  }

  return null;
};

const getPath = (record: UnknownRecord, path: string): unknown => {
  let current: unknown = record;
  for (const part of path.split('.')) {
    if (!isRecord(current)) {
      return undefined;
    }

    current = current[part];
  }

  return current;
};

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

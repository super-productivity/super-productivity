import type { VantaManagerItem } from '../domain/vanta-item';

export interface VantaTaskDraft {
  title: string;
  notes: string;
  deadlineDay?: string;
  externalId: string;
  externalUrl: string;
  sourceKey: string;
}

export const markerForSourceKey = (sourceKey: string): string =>
  `vanta-external-id:${sourceKey.replace('vanta:', '')}`;

export const mapVantaItemToTask = (item: VantaManagerItem): VantaTaskDraft => {
  const sourceKey = `vanta:${item.kind}:${item.externalId}`;

  return {
    title: `[Vanta] ${item.title}`,
    notes: [
      'Source: Vanta',
      `Type: ${item.kind}`,
      `Severity: ${item.severity}`,
      `Status: ${item.status}`,
      item.owner ? `Owner: ${item.owner}` : undefined,
      `Failing entities: ${item.failingEntityCount} ${item.failingEntityLabel}`,
      item.dueAt ? `Deadline: ${item.dueAt}` : undefined,
      '',
      item.description,
      '',
      `Open in Vanta: ${item.externalUrl}`,
      '',
      markerForSourceKey(sourceKey),
    ]
      .filter((line): line is string => Boolean(line))
      .join('\n'),
    deadlineDay: item.dueAt?.slice(0, 10),
    externalId: item.externalId,
    externalUrl: item.externalUrl,
    sourceKey,
  };
};

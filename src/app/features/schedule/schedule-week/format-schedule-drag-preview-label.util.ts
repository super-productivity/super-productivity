import { msToString } from '../../../ui/duration/ms-to-string.pipe';

interface FormatScheduleDragPreviewLabelParams {
  formatTime: (timestamp: number) => string;
  startTimestamp: number;
  durationInHours?: number | null;
  /** Adds the duration, for a resize, where the duration is what changes. */
  isWithDuration?: boolean;
}

const MS_PER_HOUR = 60 * 60 * 1000;

export const formatScheduleDragPreviewLabel = ({
  durationInHours,
  formatTime,
  isWithDuration = false,
  startTimestamp,
}: FormatScheduleDragPreviewLabelParams): string => {
  const startLabel = formatTime(startTimestamp);

  if (!durationInHours || durationInHours <= 0) {
    return startLabel;
  }

  const durationMs = Math.round(durationInHours * MS_PER_HOUR);
  if (durationMs <= 0) {
    return startLabel;
  }

  const rangeLabel = `${startLabel} – ${formatTime(startTimestamp + durationMs)}`;
  const durationLabel = isWithDuration ? msToString(durationMs, false, true) : '';
  return durationLabel ? `${rangeLabel} (${durationLabel})` : rangeLabel;
};

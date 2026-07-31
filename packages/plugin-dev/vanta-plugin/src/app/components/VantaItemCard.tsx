import type { VantaManagerItem } from '../../domain/vanta-item';

interface VantaItemCardProps {
  item: VantaManagerItem;
  isCreating: boolean;
  onCreateTask: (item: VantaManagerItem) => void;
}

export function VantaItemCard(props: VantaItemCardProps) {
  const formattedDueDate = () => formatFullDate(props.item.dueAt);
  const dueStatus = () => getDueStatus(props.item.dueAt);

  return (
    <article class="item-card">
      <div class="item-main">
        <div class="item-meta-row">
          {props.item.owner && <span class="status-pill">{props.item.owner}</span>}
          <span class="status-pill">{props.item.testMode}</span>
          <span class={`status-pill ${dueStatusClass(props.item.dueAt)}`}>{dueStatus()}</span>
        </div>
        <h3>{props.item.title}</h3>
        <div class="item-summary">
          <strong class="entity-count">
            {props.item.failingEntityCount} {props.item.failingEntityLabel}
          </strong>
          {formattedDueDate() && <time class="due-date">{formattedDueDate()}</time>}
        </div>
        {props.item.description && <p>{props.item.description}</p>}
      </div>
      <div class="item-actions">
        <a href={props.item.externalUrl} target="_blank" rel="noreferrer">
          Open
        </a>
        <button disabled={props.isCreating} onClick={() => props.onCreateTask(props.item)}>
          {props.isCreating ? 'Creating...' : 'Create task'}
        </button>
      </div>
    </article>
  );
}

const fullDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

const formatFullDate = (dateValue: string | undefined): string | null => {
  const parsed = parseDate(dateValue);
  return parsed ? fullDateFormatter.format(parsed) : null;
};

const getDueStatus = (dateValue: string | undefined): string => {
  const parsed = parseDate(dateValue);
  if (!parsed) {
    return 'No due date';
  }

  const today = startOfUtcDay(new Date());
  const dueDay = startOfUtcDay(parsed);
  const diffDays = Math.ceil((dueDay.getTime() - today.getTime()) / 86_400_000);

  if (diffDays < 0) {
    return 'Overdue';
  }

  return diffDays <= 7 ? 'Due soon' : 'Scheduled';
};

const dueStatusClass = (dateValue: string | undefined): string => {
  const status = getDueStatus(dateValue);
  if (status === 'Overdue') {
    return 'due-state-overdue';
  }

  return status === 'Due soon' ? 'due-state-soon' : '';
};

const parseDate = (dateValue: string | undefined): Date | null => {
  if (!dateValue) {
    return null;
  }

  const dateOnlyMatch = dateValue.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (dateOnlyMatch) {
    return new Date(
      Date.UTC(Number(dateOnlyMatch[1]), Number(dateOnlyMatch[2]) - 1, Number(dateOnlyMatch[3])),
    );
  }

  const parsed = new Date(dateValue);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const startOfUtcDay = (date: Date): Date =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

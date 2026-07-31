import { Show } from 'solid-js';

interface SyncStatusProps {
  fetchedAt: string | null;
  itemCount: number;
  loading: boolean;
  error: string | null;
}

export function SyncStatus(props: SyncStatusProps) {
  return (
    <section class="sync-status" aria-live="polite">
      <Show when={props.loading}>
        <span>Refreshing Vanta...</span>
      </Show>
      <Show when={!props.loading && props.error}>
        <span class="error-text">{props.error}</span>
      </Show>
      <Show when={!props.loading && !props.error && props.fetchedAt}>
        <span>
          {props.itemCount} open item{props.itemCount === 1 ? '' : 's'} fetched{' '}
          {window.PluginAPI.formatDate(props.fetchedAt ?? '', 'datetime')}
        </span>
      </Show>
      <Show when={!props.loading && !props.error && !props.fetchedAt}>
        <span>No Vanta snapshot loaded.</span>
      </Show>
    </section>
  );
}

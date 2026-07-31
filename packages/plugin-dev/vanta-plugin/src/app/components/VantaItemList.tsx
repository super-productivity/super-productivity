import { For, Show } from 'solid-js';
import type { VantaManagerItem } from '../../domain/vanta-item';
import { VantaItemCard } from './VantaItemCard';

interface VantaItemListProps {
  items: VantaManagerItem[];
  creatingSourceKey: string | null;
  onCreateTask: (item: VantaManagerItem) => void;
}

export function VantaItemList(props: VantaItemListProps) {
  return (
    <section class="item-list">
      <Show
        when={props.items.length > 0}
        fallback={<p class="empty-state">No matching Vanta tests.</p>}
      >
        <For each={props.items}>
          {(item) => (
            <VantaItemCard
              item={item}
              isCreating={props.creatingSourceKey === `${item.kind}:${item.externalId}`}
              onCreateTask={props.onCreateTask}
            />
          )}
        </For>
      </Show>
    </section>
  );
}

import { For } from 'solid-js';
import { Action, ActionType } from '../../types';

interface ActionInputProps {
  action: Action;
  onChange: (action: Action) => void;
  onRemove: () => void;
}

export function ActionInput(props: ActionInputProps) {
  const types: ActionType[] = [
    'createTask',
    'deleteTask',
    'addTag',
    'moveToProject',
    'displaySnack',
    'displayDialog',
    'webhook',
  ];

  return (
    <div class="row">
      <div class="grow">
        <select
          value={props.action.type}
          onChange={(e) =>
            props.onChange({ ...props.action, type: e.currentTarget.value as ActionType })
          }
        >
          <For each={types}>{(t) => <option value={t}>{t}</option>}</For>
        </select>
      </div>
      <div class="grow">
        <input
          type="text"
          value={props.action.value}
          onInput={(e) => props.onChange({ ...props.action, value: e.currentTarget.value })}
          placeholder="Value"
        />
      </div>
      <button
        class="btn-icon"
        onClick={props.onRemove}
        title="Remove Action"
        aria-label="Remove Action"
      >
        <span class="material-icons" aria-hidden="true">
          close
        </span>
      </button>
    </div>
  );
}

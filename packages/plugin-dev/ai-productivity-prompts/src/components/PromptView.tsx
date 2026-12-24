import { Component, createSignal, Show, For, onMount } from 'solid-js';
import { PromptCategory } from '../types';
import {
  renderPrompt,
  formatTasksAsMarkdown,
  copyToClipboard,
  AI_PROVIDERS,
  AIProviderId,
  createAIProviderUrl,
  isValidProjectSelection,
} from '../utils';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { useTaskData } from '../hooks/useApi';
import { Button } from './shared/Button';
import { LoadingSpinner } from './shared/LoadingSpinner';

interface SelectedPrompt {
  category: PromptCategory;
  prompt: { title: string; template: string };
}

interface PromptViewProps {
  selectedPrompt: SelectedPrompt;
  onUpdatePrompt: (prompt: string) => void;
}

const TASK_SELECTION_KEY = 'ai-productivity-task-selection';

const PromptView: Component<PromptViewProps> = (props) => {
  const [taskSelection, setTaskSelection] = useLocalStorage(TASK_SELECTION_KEY, 'none');
  const [taskCounts, setTaskCounts] = createSignal<Record<string, number>>({});
  const [taskPreviews, setTaskPreviews] = createSignal<Record<string, string[]>>({});
  const [projects, setProjects] = createSignal<Array<{ id: string; title: string }>>([]);
  const [generatedPrompt, setGeneratedPrompt] = createSignal<string>('');
  const [copyButtonText, setCopyButtonText] = createSignal('📋 Copy to clipboard');
  const [selectedProviderId, setSelectedProviderId] =
    createSignal<AIProviderId>('chatgpt');

  const { isLoading, loadTaskCounts, getTasksForSelection } = useTaskData();

  const loadAllTaskData = async () => {
    const { counts, previews, projects: loadedProjects } = await loadTaskCounts();
    setTaskCounts(counts);
    setTaskPreviews(previews);
    setProjects(loadedProjects);
  };

  const validateAndUpdateSelection = () => {
    const currentSelection = taskSelection();
    if (!isValidProjectSelection(currentSelection, projects())) {
      setTaskSelection('none');
    }
  };

  const regeneratePrompt = async () => {
    const prompt = props.selectedPrompt?.prompt;
    if (!prompt) return;

    let tasksMd = '';
    const selection = taskSelection();

    if (selection !== 'none') {
      const tasks = await getTasksForSelection(selection);
      if (tasks.length > 0) {
        tasksMd = formatTasksAsMarkdown(tasks);
      }
    }

    const rendered = renderPrompt(prompt.template, tasksMd);
    setGeneratedPrompt(rendered);
    props.onUpdatePrompt(rendered);
  };

  const handleTaskSelectionChange = async (newSelection: string) => {
    setTaskSelection(newSelection);
    await regeneratePrompt();
  };

  const handleCopyToClipboard = async () => {
    const success = await copyToClipboard(generatedPrompt());

    if (success) {
      setCopyButtonText('Copied!');
      setTimeout(() => setCopyButtonText('📋 Copy to clipboard'), 1500);
    }
  };

  const selectedProvider = () =>
    AI_PROVIDERS.find((provider) => provider.id === selectedProviderId()) ??
    AI_PROVIDERS[0];

  const getProviderNotice = () => {
    switch (selectedProvider().id) {
      case 'chatgpt':
        return 'ChatGPT may send the prompt immediately if you’re signed out.';
      case 'gemini':
        return 'Gemini doesn’t support prompt links. The prompt is copied when you open it; paste it in Gemini.';
      case 'perplexity':
      case 'mistral':
        return 'This provider sends the prompt immediately when opened.';
      default:
        return '';
    }
  };

  const handleOpenInProvider = () => {
    const provider = selectedProvider();
    window.open(
      createAIProviderUrl(provider.id, generatedPrompt()),
      '_blank',
      'noopener,noreferrer',
    );

    if (provider.id === 'gemini') {
      void handleCopyToClipboard();
    }
  };

  const getSelectionDisplayName = () => {
    const selection = taskSelection();
    if (selection === 'today') return "Today's tasks";
    if (selection === 'context') return 'Context tasks';
    if (selection === 'all') return 'All tasks';
    if (selection.startsWith('project-')) {
      const project = projects().find((p) => `project-${p.id}` === selection);
      return project?.title || 'Project';
    }
    return '';
  };

  onMount(async () => {
    await loadAllTaskData();
    validateAndUpdateSelection();
    await regeneratePrompt();
  });

  return (
    <div class="stack page-fade">
      <h2 class="intro">{props.selectedPrompt.prompt.title}</h2>

      <div class="card">
        <div class="stack">
          <div class="field">
            <label for="task-selection">Include tasks in prompt:</label>
            <select
              id="task-selection"
              value={taskSelection()}
              onChange={(e) => handleTaskSelectionChange(e.target.value)}
            >
              <option value="none">No tasks</option>
              <option value="today">
                Today's tasks ({taskCounts().today || 0} tasks)
              </option>
              <option value="context">
                Current project/context ({taskCounts().context || 0} tasks)
              </option>
              <optgroup label="Individual Projects">
                <For each={projects()}>
                  {(project) => (
                    <option value={`project-${project.id}`}>
                      {project.title} ({taskCounts()[`project-${project.id}`] || 0} tasks)
                    </option>
                  )}
                </For>
              </optgroup>
              <option value="all">All tasks ({taskCounts().all || 0} tasks)</option>
            </select>
          </div>

          <div>
            <Show when={isLoading()}>
              <LoadingSpinner message="Loading tasks..." />
            </Show>

            <Show when={!isLoading()}>
              <Show when={taskSelection() === 'none'}>
                <span class="text-muted text-sm">No tasks will be included</span>
              </Show>

              <Show when={taskSelection() !== 'none'}>
                <TaskPreview
                  selection={taskSelection()}
                  previews={taskPreviews()}
                  counts={taskCounts()}
                  displayName={getSelectionDisplayName()}
                />
              </Show>
            </Show>
          </div>
        </div>
      </div>

      <textarea
        value={generatedPrompt()}
        readonly
        rows="15"
      />

      <div class="field">
        <label for="ai-provider">AI provider:</label>
        <select
          id="ai-provider"
          value={selectedProviderId()}
          onChange={(event) =>
            setSelectedProviderId(event.currentTarget.value as AIProviderId)
          }
        >
          <For each={AI_PROVIDERS}>
            {(provider) => <option value={provider.id}>{provider.label}</option>}
          </For>
        </select>
        <Show when={getProviderNotice()}>
          {(notice) => <span class="text-muted text-sm">{notice()}</span>}
        </Show>
      </div>

      <div class="actions">
        <Button onClick={handleCopyToClipboard}>{copyButtonText()}</Button>
        <button
          class="btn-outline"
          onClick={handleOpenInProvider}
        >
          🤖 Open in {selectedProvider().label}
        </button>
      </div>
    </div>
  );
};

// Extracted TaskPreview component
const TaskPreview: Component<{
  selection: string;
  previews: Record<string, string[]>;
  counts: Record<string, number>;
  displayName: string;
}> = (props) => {
  const tasks = () => props.previews[props.selection] || [];
  const hasNoTasks = () => tasks().length === 0;

  return (
    <div class="text-sm">
      <Show when={hasNoTasks()}>
        <span class="text-muted text-sm">No tasks available for this selection</span>
      </Show>

      <Show when={!hasNoTasks()}>
        <div class="text-primary">
          {props.displayName} ({props.counts[props.selection] || 0}):
        </div>
        <div>
          <For each={tasks().slice(0, 3)}>{(taskTitle) => <div>• {taskTitle}</div>}</For>
          <Show when={tasks().length > 3}>
            <div class="text-muted">...and {tasks().length - 3} more</div>
          </Show>
        </div>
      </Show>
    </div>
  );
};

export default PromptView;

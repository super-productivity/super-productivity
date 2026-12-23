/**
 * Renders a prompt template with optional tasks markdown
 */
export const renderPrompt = (template: string, tasksMd?: string): string => {
  if (!tasksMd) {
    return template;
  }

  return `${template}

Current tasks:
${tasksMd}`;
};

/**
 * Formats tasks as markdown checklist
 */
export const formatTasksAsMarkdown = (tasks: any[]): string => {
  return tasks.map((task) => `- [ ] ${task.title}`).join('\n');
};

/**
 * Gets today's date string in YYYY-MM-DD format
 */
export const getTodayString = (): string => {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
};

/**
 * Checks if a task was created or worked on today
 */
export const isTaskForToday = (task: any, todayStr: string): boolean => {
  if (task.isDone) return false;

  return (
    task.timeSpentOnDay?.[todayStr] > 0 ||
    new Date(task.created).toDateString() === new Date().toDateString()
  );
};

/**
 * Truncates text to specified length with ellipsis
 */
export const truncateText = (text: string, maxLength: number = 80): string => {
  if (!text) return 'No preview available';
  const firstLine = text.split('\n')[0]?.trim() || '';
  return firstLine.length > maxLength
    ? firstLine.substring(0, maxLength) + '...'
    : firstLine;
};

/**
 * Copies text to clipboard with fallback
 */
export const copyToClipboard = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    console.error('Failed to copy to clipboard:', error);
    return false;
  }
};

export const AI_PROVIDERS = [
  {
    id: 'chatgpt',
    label: 'ChatGPT',
    url: 'https://chatgpt.com/',
    queryParam: 'q',
  },
  {
    id: 'claude',
    label: 'Claude',
    url: 'https://claude.ai/new',
    queryParam: 'q',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    url: 'https://gemini.google.com/app',
  },
  {
    id: 'perplexity',
    label: 'Perplexity',
    url: 'https://www.perplexity.ai/search',
    queryParam: 'q',
  },
  {
    id: 'mistral',
    label: 'Mistral (Le Chat)',
    url: 'https://chat.mistral.ai/chat',
    queryParam: 'q',
  },
] as const;

export type AIProviderId = (typeof AI_PROVIDERS)[number]['id'];

export const createAIProviderUrl = (providerId: AIProviderId, prompt: string): string => {
  const provider = AI_PROVIDERS.find((candidate) => candidate.id === providerId);
  if (!provider) {
    throw new Error(`Unknown AI provider: ${providerId}`);
  }

  const url = new URL(provider.url);
  if ('queryParam' in provider) {
    url.searchParams.set(provider.queryParam, prompt);
  }
  return url.toString();
};

/**
 * Validates selection and returns whether project exists
 */
export const isValidProjectSelection = (
  selection: string,
  projects: Array<{ id: string }>,
): boolean => {
  if (!selection.startsWith('project-')) return true;

  const projectId = selection.replace('project-', '');
  return projects.some((p) => p.id === projectId);
};

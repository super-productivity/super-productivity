#!/bin/bash

MODELS=(
  "google/gemini-2.5-flash"
  "mistral/codestral-latest"
  "github-models/openai/gpt-4.1"
  "groq/llama-3.3-70b-versatile"
  "openrouter/qwen/qwen3-coder:free"
  "nvidia/deepseek-ai/deepseek-v3.2"
  "openrouter/deepseek/deepseek-r1:free"
)

PROMPT="Read MASTER_BLUEPRINT.md and PROGRESS_LOG.md. Pick ONLY the next uncompleted Item in order. Follow the Global Engineering Rules strictly: inspect AGENTS.md first, make minimal clean edits, run 'npm run typecheck' until exit code 0, and update PROGRESS_LOG.md with [DONE] Item #X. Do not ask questions."

for MODEL in "${MODELS[@]}"; do
  echo ">>> Cloud Worker trying: $MODEL"
  BEFORE_HASH=$(git rev-parse HEAD)

  # Kill any single model that runs longer than 15 minutes (exit code 124).
  timeout 900 opencode run --auto --model "$MODEL" "$PROMPT"
  STATUS=$?

  if [[ $STATUS -eq 124 ]]; then
    echo ">>> $MODEL timed out after 15 minutes. Rolling back..."
  elif [[ -n $(git diff --name-only) || -n $(git ls-files --others --exclude-standard) ]] && npm run typecheck; then
    echo ">>> Passed typecheck with $MODEL! Committing..."
    git add -A
    git commit -m "feat(cloud-ai): completed blueprint task via $MODEL"
    exit 0
  else
    echo ">>> $MODEL rate-limited or failed typecheck. Rolling back..."
  fi

  git reset --hard "$BEFORE_HASH"
  git clean -fd
done

echo "All free models exhausted for this cycle."
exit 1
